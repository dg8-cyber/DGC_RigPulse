import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readPowerShellError, runExe, runPowerShell, runPowerShellJson } from '../lib/ps.mjs';

// What Windows PowerShell 5.1 really sends, line by line
const fromPowerShell = (...lines) =>
  `#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">${lines
    .map((line) => `<S S="Error">${line}_x000D__x000A_</S>`)
    .join('')}</Objs>`;

describe('Errors in plain words', () => {
  it('takes only the message out of a PowerShell error', () => {
    assert.equal(
      readPowerShellError(
        fromPowerShell(
          'Set-ItemProperty : Requested registry access is not allowed.',
          'At line:1 char:239',
          "+ ... yContinue\"; Set-ItemProperty -Path 'HKLM:\\SECURITY' -Name RigPulse -V ...",
          '+                 ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~',
          '    + CategoryInfo          : PermissionDenied: (HKEY_LOCAL_MACHINE\\SECURITY:String) [Set-ItemProperty], SecurityExcep ',
          '   tion',
          '    + FullyQualifiedErrorId : System.Security.SecurityException,Microsoft.PowerShell.Commands.SetItemPropertyCommand',
          ' '
        )
      ),
      'Requested registry access is not allowed.'
    );
  });

  it('puts a long message back together and reads special characters', () => {
    assert.equal(
      readPowerShellError(
        fromPowerShell(
          'New-Object : Retrieving the COM class factory for component with CLSID {00000000-0000-0000-0000-000000000000} failed ',
          'due to the following error: 80040154 Class &lt;not&gt; registered &amp; Sch_x00FC_ssel_x005F_x000D_.',
          'At line:1 char:239',
          '+ ... New-Object -ComObject ...',
          '    + CategoryInfo          : ResourceUnavailable: (:) [New-Object], COMException',
          ' '
        )
      ),
      'Retrieving the COM class factory for component with CLSID {00000000-0000-0000-0000-000000000000} failed due to the following error: 80040154 Class <not> registered & Schüssel_x000D_.'
    );
  });

  it('finds the message without a place in the script, inside a .NET error, and in the last of two errors', () => {
    const syntaxError = fromPowerShell(
      "Missing condition in if statement after 'if ('.",
      '    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException',
      '    + FullyQualifiedErrorId : IfStatementMissingCondition',
      ' '
    );
    assert.equal(readPowerShellError(syntaxError), "Missing condition in if statement after 'if ('.");

    const twoErrors = fromPowerShell(
      "Get-Item : Cannot find path 'C:\\one' because it does not exist.",
      'At line:1 char:239',
      "+ ... Get-Item 'C:\\one' ...",
      '    + CategoryInfo          : ObjectNotFound: (C:\\one:String) [Get-Item], ItemNotFoundException',
      ' ',
      'Exception calling "ReadAllText" with "1" argument(s): "Could not find a part of the path \'C:\\two.txt\'."',
      'At line:1 char:258',
      "+ ... [IO.File]::ReadAllText('C:\\two.txt')",
      '    + CategoryInfo          : NotSpecified: (:) [], MethodInvocationException',
      ' '
    );
    assert.equal(readPowerShellError(twoErrors), "Could not find a part of the path 'C:\\two.txt'.");
  });

  it('keeps what another program said, and stays empty when nobody said anything', () => {
    assert.equal(readPowerShellError('ERROR: The system was unable to find it.\r\n'), 'ERROR: The system was unable to find it.');
    assert.equal(readPowerShellError('#< CLIXML\r\n<Objs Version="1.1.0.1"></Objs>'), '');
    assert.equal(readPowerShellError(''), '');
  });

  it('says why a program did not start or finish', async () => {
    const missing = await runExe('not-a-program-on-this-pc.exe');
    assert.equal(
      missing.stderr,
      'RigPulse could not start not-a-program-on-this-pc.exe, because it is missing on this PC.'
    );
    assert.equal(missing.code, 'ENOENT');

    const slow = await runExe(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 300 });
    assert.equal(slow.stderr, 'Windows took too long to answer. Please try again in a moment.');
    assert.equal(slow.timedOut, true);

    const silent = await runExe(process.execPath, ['-e', 'process.exit(5)']);
    assert.deepEqual([silent.ok, silent.stderr, silent.exitCode], [false, '', 5]);
  });

  it('does the same with the real Windows PowerShell', { skip: process.platform !== 'win32' }, async () => {
    assert.equal((await runPowerShell("throw 'Schlüssel fehlt'")).stderr, 'Schlüssel fehlt');
    const long = await runPowerShell(`${'# a long script\n'.repeat(3000)}Get-Item 'C:\\not here' -ErrorAction Stop`);
    assert.match(long.stderr, /^[^:]*'C:\\not here'[^+]*\.$/);
    assert.equal((await runPowerShellJson('exit 5')).error, 'Windows PowerShell stopped with error code 5.');
    const slow = await runPowerShell('Start-Sleep 20', { timeoutMs: 1500 });
    assert.equal(slow.stderr, 'Windows took too long to answer. Please try again in a moment.');
  });
});
