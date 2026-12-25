import { execFile, spawn } from 'node:child_process';
import path from 'node:path';

const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';

/**
 * The full path of a program that comes with Windows, such as ('System32', 'powercfg.exe'). A bare
 * name is also looked up in folders where other programs can put a file with the same name.
 */
export function windowsProgram(...segments) {
  return process.platform === 'win32' ? path.join(SYSTEM_ROOT, ...segments) : segments.at(-1);
}

export const PS_EXE = windowsProgram('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/**
 * Build a clean environment for Windows PowerShell 5.1 child processes.
 * Strips inherited PSModulePath (which breaks PS 5.1 cmdlets like Get-AuthenticodeSignature
 * when launched from PowerShell 7 / pwsh) and pins strictly to OS system module paths.
 */
export function buildCleanPowerShellEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'psmodulepath') {
      delete env[key];
    }
  }
  if (process.platform === 'win32') {
    const sysRoot = baseEnv.SystemRoot || baseEnv.SYSTEMROOT || SYSTEM_ROOT;
    const progFiles = baseEnv.ProgramFiles || baseEnv.PROGRAMFILES || 'C:\\Program Files';
    const sysModules = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
    const pfModules = path.join(progFiles, 'WindowsPowerShell', 'Modules');
    env.PSModulePath = `${sysModules};${pfModules}`;
  }
  return env;
}
const TASKKILL_EXE = windowsProgram('System32', 'taskkill.exe');
const REG_EXE = windowsProgram('System32', 'reg.exe');
const FLTMC_EXE = windowsProgram('System32', 'fltmc.exe');

// Exact Windows .NET OEM single-byte tables (bytes 0x80..0xFF) for codepages not in WHATWG TextDecoder
const OEM_SINGLE_BYTE_TABLES = {
  437: '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00a2\u00a3\u00a5\u20a7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u2310\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255d\u255c\u255b\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u255e\u255f\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u2567\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256b\u256a\u2518\u250c\u2588\u2584\u258c\u2590\u2580\u03b1\u00df\u0393\u03c0\u03a3\u03c3\u00b5\u03c4\u03a6\u0398\u03a9\u03b4\u221e\u03c6\u03b5\u2229\u2261\u00b1\u2265\u2264\u2320\u2321\u00f7\u2248\u00b0\u2219\u00b7\u221a\u207f\u00b2\u25a0\u00a0',
  850: '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00f8\u00a3\u00d8\u00d7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u00ae\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u00c1\u00c2\u00c0\u00a9\u2563\u2551\u2557\u255d\u00a2\u00a5\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u00e3\u00c3\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u00a4\u00f0\u00d0\u00ca\u00cb\u00c8\u0131\u00cd\u00ce\u00cf\u2518\u250c\u2588\u2584\u00a6\u00cc\u2580\u00d3\u00df\u00d4\u00d2\u00f5\u00d5\u00b5\u00fe\u00de\u00da\u00db\u00d9\u00fd\u00dd\u00af\u00b4\u00ad\u00b1\u2017\u00be\u00b6\u00a7\u00f7\u00b8\u00b0\u00a8\u00b7\u00b9\u00b3\u00b2\u25a0\u00a0',
  852: '\u00c7\u00fc\u00e9\u00e2\u00e4\u016f\u0107\u00e7\u0142\u00eb\u0150\u0151\u00ee\u0179\u00c4\u0106\u00c9\u0139\u013a\u00f4\u00f6\u013d\u013e\u015a\u015b\u00d6\u00dc\u0164\u0165\u0141\u00d7\u010d\u00e1\u00ed\u00f3\u00fa\u0104\u0105\u017d\u017e\u0118\u0119\u00ac\u017a\u010c\u015f\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u00c1\u00c2\u011a\u015e\u2563\u2551\u2557\u255d\u017b\u017c\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u0102\u0103\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u00a4\u0111\u0110\u010e\u00cb\u010f\u0147\u00cd\u00ce\u011b\u2518\u250c\u2588\u2584\u0162\u016e\u2580\u00d3\u00df\u00d4\u0143\u0144\u0148\u0160\u0161\u0154\u00da\u0155\u0170\u00fd\u00dd\u0163\u00b4\u00ad\u02dd\u02db\u02c7\u02d8\u00a7\u00f7\u00b8\u00b0\u00a8\u02d9\u0171\u0158\u0159\u25a0\u00a0',
  857: '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u0131\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u0130\u00d6\u00dc\u00f8\u00a3\u00d8\u015e\u015f\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u011e\u011f\u00bf\u00ae\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u00c1\u00c2\u00c0\u00a9\u2563\u2551\u2557\u255d\u00a2\u00a5\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u00e3\u00c3\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u00a4\u00ba\u00aa\u00ca\u00cb\u00c8\uf8bb\u00cd\u00ce\u00cf\u2518\u250c\u2588\u2584\u00a6\u00cc\u2580\u00d3\u00df\u00d4\u00d2\u00f5\u00d5\u00b5\uf8bc\u00d7\u00da\u00db\u00d9\u00ec\u00ff\u00af\u00b4\u00ad\u00b1\uf8bd\u00be\u00b6\u00a7\u00f7\u00b8\u00b0\u00a8\u00b7\u00b9\u00b3\u00b2\u25a0\u00a0',
};

const OEM_TEXT_DECODER_LABELS = {
  866: 'ibm866',
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  65001: 'utf-8',
};

let cachedOemCodePage = null;
let oemCodePageInFlight = null;

export function getCachedWindowsOemCodePage() {
  return cachedOemCodePage ?? 437;
}

export async function getWindowsOemCodePage() {
  if (cachedOemCodePage !== null) return cachedOemCodePage;
  if (process.platform !== 'win32') {
    cachedOemCodePage = 65001;
    return cachedOemCodePage;
  }
  if (oemCodePageInFlight) return oemCodePageInFlight;
  oemCodePageInFlight = (async () => {
    try {
      const { stdout } = await execFileWithTreeTimeout(
        REG_EXE,
        ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'OEMCP'],
        { timeoutMs: 4000, maxBuffer: 64 * 1024 }
      );
      const match = String(stdout || '').match(/OEMCP\s+REG_SZ\s+(\d+)/i);
      const cp = match ? Number.parseInt(match[1], 10) : NaN;
      if (Number.isInteger(cp) && cp > 0) {
        cachedOemCodePage = cp;
        return cachedOemCodePage;
      }
    } catch {
      // fall back to default below
    }
    return 437;
  })();
  try {
    return await oemCodePageInFlight;
  } finally {
    oemCodePageInFlight = null;
  }
}

export function decodeWindowsOemBuffer(buf, codePage = getCachedWindowsOemCodePage()) {
  if (!buf) return '';
  if (typeof buf === 'string') return buf.replace(/^\uFEFF/, '');
  const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (buffer.length === 0) return '';
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  const cp = Number(codePage);
  if (cp === 65001) {
    return buffer.toString('utf8').replace(/^\uFEFF/, '');
  }
  const table = OEM_SINGLE_BYTE_TABLES[cp];
  if (table) {
    let out = '';
    for (let i = 0; i < buffer.length; i += 1) {
      const b = buffer[i];
      out += b < 0x80 ? String.fromCharCode(b) : table[b - 0x80];
    }
    return out;
  }
  const label = OEM_TEXT_DECODER_LABELS[cp];
  if (label) {
    try {
      return new TextDecoder(label).decode(buffer).replace(/^\uFEFF/, '');
    } catch {
      // fall through to utf8
    }
  }
  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}

// Stay well under Windows CreateProcessW's 32,767-char command-line limit
const MAX_ENCODED_COMMAND_CHARS = 24_000;
const UTF8_PREAMBLE =
  '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
  '$OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
  '$ProgressPreference = "SilentlyContinue"; ';

// UTF-8 stdin bootstrap executed via -EncodedCommand so PowerShell 5.1 reads the
// full script as UTF-8 and parses multi-line blocks cleanly (unlike -Command -).
// Read/dispose inside an isolated inner scriptblock so no helper variables leak into script scope.
const STDIN_BOOTSTRAP_ENCODED = Buffer.from(
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
    '$OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
    '$ProgressPreference = "SilentlyContinue"; ' +
    '& ([ScriptBlock]::Create((& { $sr = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false)); try { return $sr.ReadToEnd().TrimStart([char]0xFEFF) } finally { $sr.Dispose() } })))',
  'utf16le'
).toString('base64');

function killProcessTree(pid, onDone) {
  let doneCalled = false;
  const finish = () => {
    if (doneCalled) return;
    doneCalled = true;
    onDone?.();
  };
  if (!pid || !Number.isInteger(pid) || pid <= 0) {
    finish();
    return;
  }
  if (process.platform === 'win32') {
    // Keep the safety fallback strictly above taskkill's 4000ms timeout so we never
    // kill the parent PID while taskkill /T /F is still snapshotting the process tree.
    const fallback = setTimeout(finish, 4300);
    fallback.unref?.();
    try {
      const killer = execFile(
        TASKKILL_EXE,
        ['/T', '/F', '/PID', String(pid)],
        { windowsHide: true, timeout: 4000 },
        () => {
          clearTimeout(fallback);
          finish();
        }
      );
      killer.unref?.();
    } catch {
      clearTimeout(fallback);
      finish();
    }
    return;
  }
  finish();
}

/**
 * Says in plain words why a program did not start or did not finish. Returns '' for a program that ran
 * and failed, because then its own error text says more.
 */
export function explainNoAnswer(exe, { code, timedOut } = {}) {
  const name = path.win32.basename(exe);
  if (timedOut) return 'Windows took too long to answer. Please try again in a moment.';
  if (typeof code !== 'string') return '';
  if (code === 'ENOENT') return `RigPulse could not start ${name}, because it is missing on this PC.`;
  if (code === 'EACCES' || code === 'EPERM') {
    return `Windows did not let RigPulse start ${name}. Security software may be blocking it.`;
  }
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return `${name} sent more text than RigPulse can read.`;
  return `RigPulse could not start ${name} (${code}).`;
}

const XML_ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/**
 * Takes the message out of a PowerShell error. PowerShell sends errors as XML, in lines of up to 120
 * characters, and adds the place in the script to each one. The last error is the one that stopped it.
 */
export function readPowerShellError(stderr) {
  const text = String(stderr ?? '').trim();
  const lines = [...text.matchAll(/<S S="Error">([^<]*)<\/S>/g)].map(([, line]) =>
    line
      .replace(/_x([0-9A-F]{4})_/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => XML_ENTITIES[name])
      .trimEnd()
  );
  if (lines.length === 0) return text.startsWith('#< CLIXML') ? '' : text;

  const [message] = lines
    .join('\n')
    .trim()
    .split(/\n{2,}/)
    .at(-1)
    .split(/\n[^\n]*\n\+ |\n +\+ /); // The place in the script, or the kind of error if there is no place
  return message
    .replace(/\s+/g, ' ')
    .replace(/^[A-Za-z]+-[A-Za-z]+ : /, '')
    .replace(/^[^":]*"[^"]*"[^":]*"?\d+"?[^":]*:\s*"(.*)"$/, '$1') // Exception calling "Open" with "1" argument(s): "..."
    .trim();
}

function runPowerShellViaStdin(fullScript, { timeoutMs, maxBuffer, signal }) {
  return new Promise((resolve) => {
    const stoppedResult = {
      ok: false,
      stdout: '',
      stderr: '',
      exitCode: 1,
      timedOut: false,
      stopped: true,
    };

    if (signal?.aborted) {
      resolve(stoppedResult);
      return;
    }

    const child = spawn(
      PS_EXE,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        STDIN_BOOTSTRAP_ENCODED,
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: buildCleanPowerShellEnv() }
    );
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let stopped = false;
    let bufferExceeded = false;
    let settled = false;
    let timer = null;
    let graceTimer = null;
    let outputTimer = null;

    const cleanupStreams = () => {
      try {
        child.stdin?.destroy();
      } catch {
        // ignore
      }
      try {
        child.stdout?.destroy();
      } catch {
        // ignore
      }
      try {
        child.stderr?.destroy();
      } catch {
        // ignore
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      clearTimeout(outputTimer);
      signal?.removeEventListener('abort', stop);
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      resolve(result);
    };

    const terminateAndFinish = (result, waitGraceMs = 700) => {
      try {
        child.stdin?.destroy();
      } catch {
        // ignore
      }
      killProcessTree(child.pid, () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      });
      if (graceTimer || settled) return;
      graceTimer = setTimeout(() => {
        cleanupStreams();
        finish(stopped ? stoppedResult : result);
      }, waitGraceMs);
      graceTimer.unref?.();
    };

    const tooMuchOutput = {
      ok: false,
      stdout: '',
      stderr: explainNoAnswer(PS_EXE, { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }),
      exitCode: 1,
      code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      timedOut: false,
    };

    const failOnMaxBuffer = () => {
      if (bufferExceeded || timedOut) return;
      bufferExceeded = true;
      terminateAndFinish(tooMuchOutput);
    };

    timer =
      timeoutMs === null
        ? null
        : setTimeout(() => {
            if (bufferExceeded || settled || stopped) return;
            timedOut = true;
            terminateAndFinish({
              ok: false,
              stdout: stdout.trim(),
              stderr: explainNoAnswer(PS_EXE, { timedOut }),
              exitCode: 1,
              timedOut: true,
            });
          }, timeoutMs);
    timer?.unref();

    function stop() {
      if (settled) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      terminateAndFinish(stoppedResult);
    }
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.stdout.on('data', (chunk) => {
      if (timedOut || bufferExceeded || settled) return;
      const bytes = Buffer.byteLength(chunk, 'utf8');
      if (stdoutBytes + bytes > maxBuffer) {
        failOnMaxBuffer();
        return;
      }
      stdoutBytes += bytes;
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (timedOut || bufferExceeded || settled) return;
      const bytes = Buffer.byteLength(chunk, 'utf8');
      if (stderrBytes + bytes > maxBuffer) {
        failOnMaxBuffer();
        return;
      }
      stderrBytes += bytes;
      stderr += chunk;
    });
    child.on('error', (err) => {
      finish({
        ok: false,
        stdout: stdout.trim(),
        stderr: explainNoAnswer(PS_EXE, err),
        exitCode: 1,
        code: err.code,
        timedOut,
      });
    });
    child.once('exit', () => {
      if (settled) return;
      outputTimer = setTimeout(cleanupStreams, OUTPUT_CLOSE_GRACE_MS);
      outputTimer.unref?.();
    });
    child.on('close', (code) => {
      if (bufferExceeded || stopped) {
        finish(stopped ? stoppedResult : tooMuchOutput);
        return;
      }
      const rawCode = typeof code === 'number' ? code : 1;
      const exitCode = timedOut && rawCode === 0 ? 1 : rawCode;
      finish({
        ok: exitCode === 0 && !timedOut && !bufferExceeded,
        stdout: stdout.trim(),
        stderr: explainNoAnswer(PS_EXE, { timedOut }) || readPowerShellError(stderr),
        exitCode,
        timedOut,
      });
    });
    child.stdin.on('error', () => {});
    const cleanScript = String(fullScript || '').replace(/^\uFEFF+/, '');
    child.stdin.end(`${cleanScript}\n`, 'utf8');
  });
}

// How long a finished program's output may stay open. Something it started, such as a newly installed
// app, can hold on to it for hours.
const OUTPUT_CLOSE_GRACE_MS = 2000;

/**
 * Runs a program and collects its output. `timeoutMs: null` lets it take as long as it needs, and
 * aborting `signal` stops it together with everything it started. A stopped program is reported once it
 * has really ended, with `stopped: true` on the error.
 */
export function execFileWithTreeTimeout(
  exe,
  args,
  { timeoutMs, maxBuffer, encoding = 'utf8', env, signal } = {}
) {
  const isBuffer = encoding === 'buffer';
  const emptyOut = () => (isBuffer ? Buffer.alloc(0) : '');
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let stopped = false;
    let settled = false;
    let timer = null;
    let graceTimer = null;
    let outputTimer = null;

    const cleanUp = () => {
      clearTimeout(timer);
      clearTimeout(outputTimer);
      signal?.removeEventListener('abort', stop);
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
    };

    const makeTimeoutError = (stdout = emptyOut(), stderr = emptyOut()) => {
      const timeoutErr = new Error(`Command timed out after ${timeoutMs}ms`);
      timeoutErr.stdout = stdout;
      timeoutErr.stderr = isBuffer
        ? Buffer.isBuffer(stderr) && stderr.length > 0
          ? stderr
          : Buffer.from(timeoutErr.message, 'utf8')
        : stderr || timeoutErr.message;
      timeoutErr.timedOut = true;
      return timeoutErr;
    };

    if (signal?.aborted) {
      const stopErr = new Error('Operation was stopped.');
      stopErr.stdout = emptyOut();
      stopErr.stderr = emptyOut();
      stopErr.timedOut = false;
      stopErr.stopped = true;
      reject(stopErr);
      return;
    }

    const child = execFile(
      exe,
      args,
      {
        maxBuffer,
        windowsHide: true,
        encoding: isBuffer ? 'buffer' : 'utf8',
        ...(env ? { env } : {}),
      },
      (err, stdout, stderr) => {
        cleanUp();
        if (settled) return;
        settled = true;
        if (err) {
          err.stdout = stdout ?? err.stdout ?? emptyOut();
          err.stderr = stderr ?? err.stderr ?? emptyOut();
          err.timedOut = timedOut;
          err.stopped = stopped;
          reject(err);
        } else if (timedOut) {
          reject(makeTimeoutError(stdout ?? emptyOut(), stderr ?? emptyOut()));
        } else {
          resolve({ stdout: stdout ?? emptyOut(), stderr: stderr ?? emptyOut() });
        }
      }
    );

    const terminate = () => {
      try {
        child.stdin?.destroy();
      } catch {
        // ignore
      }
      killProcessTree(child.pid, () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      });
    };

    const closeOutput = () => {
      try {
        child.stdout?.destroy();
      } catch {
        // ignore
      }
      try {
        child.stderr?.destroy();
      } catch {
        // ignore
      }
    };

    // The program's own result counts, so don't wait for whatever else still holds its output open
    child.once('exit', () => {
      if (settled) return;
      outputTimer = setTimeout(closeOutput, OUTPUT_CLOSE_GRACE_MS);
    });

    function stop() {
      if (settled) return;
      stopped = true;
      clearTimeout(timer);
      terminate();
    }
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });

    if (timeoutMs === null) return;
    timer = setTimeout(() => {
      if (settled || stopped) return;
      timedOut = true;
      terminate();
      if (!graceTimer && !settled) {
        graceTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanUp();
          closeOutput();
          child.unref?.();
          if (stopped) {
            const stopErr = new Error('Operation was stopped.');
            stopErr.stdout = emptyOut();
            stopErr.stderr = emptyOut();
            stopErr.timedOut = false;
            stopErr.stopped = true;
            reject(stopErr);
          } else {
            reject(makeTimeoutError());
          }
        }, 700);
        graceTimer.unref?.();
      }
    }, timeoutMs);
    timer.unref();
  });
}

/**
 * Safely run a PowerShell script via Base64 UTF-16LE EncodedCommand (or UTF-8 stdin bootstrap if large).
 * Never passes untrusted input through cmd.exe shell parsing. Aborting `signal` stops the script.
 */
export async function runPowerShell(script, options = {}) {
  const { timeoutMs = 20000, maxBuffer = 10 * 1024 * 1024, signal } = options;
  const cleanScript = String(script ?? '').replace(/^\uFEFF+/, '');
  const fullScript = UTF8_PREAMBLE + cleanScript;
  const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');

  if (encoded.length > MAX_ENCODED_COMMAND_CHARS) {
    return runPowerShellViaStdin(fullScript, { timeoutMs, maxBuffer, signal });
  }

  try {
    const { stdout, stderr } = await execFileWithTreeTimeout(
      PS_EXE,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encoded,
      ],
      { timeoutMs, maxBuffer, env: buildCleanPowerShellEnv(), signal }
    );
    return {
      ok: true,
      stdout: (stdout ?? '').trim(),
      stderr: (stderr ?? '').trim(),
      exitCode: 0,
    };
  } catch (err) {
    const code = typeof err?.code === 'string' ? err.code : undefined;
    const stopped = Boolean(err?.stopped);
    const timedOut = !stopped && Boolean(err?.timedOut || err?.killed);
    return {
      ok: false,
      stdout: (err?.stdout ?? '').toString().trim(),
      stderr: (!stopped && explainNoAnswer(PS_EXE, { code, timedOut })) || readPowerShellError(err?.stderr),
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      code,
      timedOut,
      stopped,
    };
  }
}

const MAX_JSON_FALLBACK_CANDIDATES = 16;
const NON_JSON_LOG_PREFIX_RE =
  /^\[(?:INFO|WARN(?:ING)?|DEBUG|ERROR|VERBOSE|TRACE|NOTICE|FATAL|LOG|OK|FAIL)\](?:[\s:]|$)/i;

function isExtractedJsonContainer(value) {
  return value !== null && typeof value === 'object';
}

function isEmptyJsonContainer(value) {
  if (Array.isArray(value)) return value.length === 0;
  return Object.keys(value).length === 0;
}

export async function runPowerShellJson(script, options = {}) {
  const result = await runPowerShell(script, options);
  if (!result.ok) {
    return {
      ok: false,
      data: null,
      error: result.stderr || `Windows PowerShell stopped with error code ${result.exitCode}.`,
    };
  }
  const cleanStdout = (result.stdout || '').replace(/^\uFEFF/, '').trim();
  if (!cleanStdout) {
    return { ok: true, data: null, error: null };
  }
  try {
    return { ok: true, data: JSON.parse(cleanStdout), error: null };
  } catch {
    // Scan backwards from the end of output collecting bounded candidate slices (skipping obvious
    // log prefixes like [INFO]/[WARN]/[DEBUG]/[ERROR]) so trailing noise never evicts valid JSON
    // and memory/backtracking stay strictly bounded.
    const col0Candidates = [];
    const indentedCandidates = [];
    let endPos = cleanStdout.length;
    while (endPos > 0 && col0Candidates.length < MAX_JSON_FALLBACK_CANDIDATES) {
      const prevNl = cleanStdout.lastIndexOf('\n', endPos - 1);
      const lineStart = prevNl === -1 ? 0 : prevNl + 1;
      const lineEnd = endPos > lineStart && cleanStdout[endPos - 1] === '\r' ? endPos - 1 : endPos;
      let firstNonWs = lineStart;
      while (
        firstNonWs < lineEnd &&
        (cleanStdout[firstNonWs] === ' ' || cleanStdout[firstNonWs] === '\t')
      ) {
        firstNonWs += 1;
      }
      if (firstNonWs < lineEnd) {
        const ch = cleanStdout[firstNonWs];
        if (ch === '{' || ch === '[') {
          const linePrefix =
            ch === '[' ? cleanStdout.slice(firstNonWs, Math.min(lineEnd, firstNonWs + 16)) : '';
          if (!linePrefix || !NON_JSON_LOG_PREFIX_RE.test(linePrefix)) {
            if (firstNonWs === lineStart) {
              col0Candidates.push({ start: firstNonWs, end: lineEnd });
            } else if (indentedCandidates.length < MAX_JSON_FALLBACK_CANDIDATES) {
              indentedCandidates.push({ start: firstNonWs, end: lineEnd });
            }
          }
        }
      }
      if (prevNl === -1) break;
      endPos = prevNl;
    }

    // Pass 1: col-0 suffix (single-line & multi-line JSON after leading warnings)
    for (let i = 0; i < col0Candidates.length; i += 1) {
      try {
        const parsed = JSON.parse(cleanStdout.slice(col0Candidates[i].start));
        if (isExtractedJsonContainer(parsed)) {
          return { ok: true, data: parsed, error: null };
        }
      } catch {
        // continue scanning col-0 candidates
      }
    }

    // Pass 2: standalone col-0 line (preferred over indented trailing lines so trailing indented JSON
    // cannot shadow an earlier col-0 JSON payload followed by warnings/noise)
    for (let i = 0; i < col0Candidates.length; i += 1) {
      const { start, end } = col0Candidates[i];
      if (end === cleanStdout.length) continue;
      try {
        const parsed = JSON.parse(cleanStdout.slice(start, end));
        if (isExtractedJsonContainer(parsed)) {
          return { ok: true, data: parsed, error: null };
        }
      } catch {
        // continue scanning standalone candidate lines
      }
    }

    // Pass 3: non-empty indented suffix; defer empty containers (`[]`/`{}`) to final fallback
    let indentedEmptyFallback;
    for (let i = 0; i < indentedCandidates.length; i += 1) {
      try {
        const parsed = JSON.parse(cleanStdout.slice(indentedCandidates[i].start));
        if (isExtractedJsonContainer(parsed)) {
          if (!isEmptyJsonContainer(parsed)) {
            return { ok: true, data: parsed, error: null };
          }
          if (indentedEmptyFallback === undefined) {
            indentedEmptyFallback = parsed;
          }
        }
      } catch {
        // continue scanning indented candidates
      }
    }

    if (indentedEmptyFallback !== undefined) {
      return { ok: true, data: indentedEmptyFallback, error: null };
    }

    return {
      ok: false,
      data: null,
      error: 'Windows gave an answer that RigPulse could not read.',
    };
  }
}

export async function runExe(exe, args = [], options = {}) {
  const {
    timeoutMs = 30000,
    maxBuffer = 10 * 1024 * 1024,
    encoding = 'utf8',
    env,
    signal,
  } = options;
  const useOem = encoding === 'oem';
  const oemCodePage = useOem ? await getWindowsOemCodePage() : null;
  const decodeOutput = (val) =>
    useOem ? decodeWindowsOemBuffer(val, oemCodePage) : (val ?? '').toString();
  try {
    const { stdout, stderr } = await execFileWithTreeTimeout(exe, args, {
      timeoutMs,
      maxBuffer,
      encoding: useOem ? 'buffer' : 'utf8',
      env,
      signal,
    });
    return {
      ok: true,
      stdout: decodeOutput(stdout),
      stderr: decodeOutput(stderr),
      exitCode: 0,
    };
  } catch (err) {
    const code = typeof err?.code === 'string' ? err.code : undefined;
    const stopped = Boolean(err?.stopped);
    const timedOut = !stopped && Boolean(err?.timedOut || err?.killed);
    return {
      ok: false,
      stdout: decodeOutput(err?.stdout),
      stderr: (!stopped && explainNoAnswer(exe, { code, timedOut })) || decodeOutput(err?.stderr),
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      code,
      timedOut,
      stopped,
    };
  }
}

let cachedAdmin = null;
let adminInFlight = null;

async function resolveIsAdminStrict() {
  if (cachedAdmin !== null) return cachedAdmin;
  if (adminInFlight) return adminInFlight;
  adminInFlight = (async () => {
    // Fast native path (~18ms vs ~165ms PS 5.1): fltmc.exe exits 0 when elevated and prints 0x80070005 when not.
    if (process.platform === 'win32') {
      try {
        const fast = await runExe(FLTMC_EXE, [], { timeoutMs: 4000 });
        if (fast.ok && fast.exitCode === 0) {
          cachedAdmin = true;
          return true;
        }
        const combined = `${fast.stdout || ''} ${fast.stderr || ''}`.toLowerCase();
        if (combined.includes('0x80070005')) {
          cachedAdmin = false;
          return false;
        }
      } catch {
        // fall through to PowerShell check
      }
    }
    const res = await runPowerShell(
      '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
    );
    const out = (res.stdout || '').trim().toLowerCase();
    if (res.ok && (out === 'true' || out === 'false')) {
      cachedAdmin = out === 'true';
      return cachedAdmin;
    }
    // Do not poison cachedAdmin on transient PowerShell failures
    const detail = res.stderr || `Windows answered "${out}".`;
    throw new Error(`RigPulse could not check whether it runs as administrator. ${detail}`);
  })();
  try {
    return await adminInFlight;
  } finally {
    adminInFlight = null;
  }
}

export async function checkIsAdminStrict() {
  return resolveIsAdminStrict();
}

export async function checkIsAdmin() {
  try {
    return await resolveIsAdminStrict();
  } catch {
    return false;
  }
}

/** The administrator status without waiting for it: true, false, or null while it is still unknown. */
export function getKnownAdminStatus() {
  return cachedAdmin;
}

// PowerShell 5.1 treats ASCII ' and Unicode curly single quotes U+2018..U+201B
// identically as single-quoted string delimiters. Double all five characters.
const PS_SINGLE_QUOTES_RE = /['\u2018\u2019\u201A\u201B]/g;

export function escapePsSingleQuoted(value) {
  return String(value).replace(PS_SINGLE_QUOTES_RE, '$&$&');
}
