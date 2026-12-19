import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PS_EXE = 'powershell.exe';
// Stay well under Windows CreateProcessW's 32,767-char command-line limit
const MAX_ENCODED_COMMAND_CHARS = 24_000;
const UTF8_PREAMBLE =
  '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
  '$OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
  '$ProgressPreference = "SilentlyContinue"; ';

function runPowerShellViaStdin(fullScript, { timeoutMs, maxBuffer }) {
  return new Promise((resolve) => {
    const child = spawn(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish({
        ok: false,
        stdout: stdout.trim(),
        stderr: (stderr || 'PowerShell command timed out').trim(),
        exitCode: 1,
        timedOut: true,
      });
    }, timeoutMs);
    timer.unref();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (stdout.length + chunk.length <= maxBuffer) stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length + chunk.length <= maxBuffer) stderr += chunk;
    });
    child.on('error', (err) => {
      finish({
        ok: false,
        stdout: stdout.trim(),
        stderr: (err?.message || 'PowerShell execution failed').trim(),
        exitCode: 1,
        timedOut,
      });
    });
    child.on('close', (code) => {
      const exitCode = typeof code === 'number' ? code : 1;
      finish({
        ok: exitCode === 0 && !timedOut,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        exitCode,
        timedOut,
      });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`${fullScript}\n`, 'utf8');
  });
}

/**
 * Safely run a PowerShell script via Base64 UTF-16LE EncodedCommand (or stdin pipe if large).
 * Never passes untrusted input through cmd.exe shell parsing.
 */
export async function runPowerShell(script, options = {}) {
  const { timeoutMs = 20000, maxBuffer = 10 * 1024 * 1024 } = options;
  const fullScript = UTF8_PREAMBLE + script;
  const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');

  if (encoded.length > MAX_ENCODED_COMMAND_CHARS) {
    return runPowerShellViaStdin(fullScript, { timeoutMs, maxBuffer });
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      PS_EXE,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encoded,
      ],
      {
        timeout: timeoutMs,
        maxBuffer,
        windowsHide: true,
        encoding: 'utf8',
      }
    );
    return {
      ok: true,
      stdout: (stdout ?? '').trim(),
      stderr: (stderr ?? '').trim(),
      exitCode: 0,
    };
  } catch (err) {
    return {
      ok: false,
      stdout: (err?.stdout ?? '').toString().trim(),
      stderr: (err?.stderr ?? err?.message ?? 'PowerShell execution failed').toString().trim(),
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      timedOut: Boolean(err?.killed),
    };
  }
}

export async function runPowerShellJson(script, options = {}) {
  const result = await runPowerShell(script, options);
  if (result.timedOut) {
    return { ok: false, data: null, error: result.stderr || 'PowerShell command timed out' };
  }
  const cleanStdout = (result.stdout || '').replace(/^\uFEFF/, '').trim();
  if (!result.ok && !cleanStdout) {
    return { ok: false, data: null, error: result.stderr || 'PowerShell command failed' };
  }
  if (!cleanStdout) {
    return { ok: true, data: null, error: null };
  }
  try {
    return { ok: true, data: JSON.parse(cleanStdout), error: null };
  } catch (parseErr) {
    // Attempt to extract JSON payload if noisy warnings (e.g. [Warning] or {GUID}) leaked to stdout
    for (let i = 0; i < cleanStdout.length; i += 1) {
      const ch = cleanStdout[i];
      if (ch !== '{' && ch !== '[') continue;
      try {
        return { ok: true, data: JSON.parse(cleanStdout.slice(i)), error: null };
      } catch {
        // continue scanning candidate start positions
      }
    }
    const lines = cleanStdout.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line.startsWith('{') && !line.startsWith('[')) continue;
      try {
        return { ok: true, data: JSON.parse(line), error: null };
      } catch {
        // continue scanning backwards by lines
      }
    }
    return {
      ok: false,
      data: null,
      error: `Failed to parse PowerShell JSON: ${parseErr.message}`,
    };
  }
}

export async function runExe(exe, args = [], options = {}) {
  const { timeoutMs = 30000, maxBuffer = 10 * 1024 * 1024 } = options;
  try {
    const { stdout, stderr } = await execFileAsync(exe, args, {
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    });
    return {
      ok: true,
      stdout: (stdout ?? '').toString(),
      stderr: (stderr ?? '').toString(),
      exitCode: 0,
    };
  } catch (err) {
    return {
      ok: false,
      stdout: (err?.stdout ?? '').toString(),
      stderr: (err?.stderr ?? err?.message ?? `${exe} failed`).toString(),
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      code: typeof err?.code === 'string' ? err.code : undefined,
      timedOut: Boolean(err?.killed),
    };
  }
}

let cachedAdmin = null;
let adminInFlight = null;
export async function checkIsAdmin() {
  if (cachedAdmin !== null) return cachedAdmin;
  if (adminInFlight) return adminInFlight;
  adminInFlight = (async () => {
    const res = await runPowerShell(
      '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
    );
    cachedAdmin = res.ok && res.stdout.toLowerCase() === 'true';
    return cachedAdmin;
  })();
  try {
    return await adminInFlight;
  } finally {
    adminInFlight = null;
  }
}

// PowerShell 5.1 treats ASCII ' and Unicode curly single quotes U+2018..U+201B
// identically as single-quoted string delimiters. Double all five characters.
const PS_SINGLE_QUOTES_RE = /['\u2018\u2019\u201A\u201B]/g;

export function escapePsSingleQuoted(value) {
  return String(value).replace(PS_SINGLE_QUOTES_RE, '$&$&');
}
