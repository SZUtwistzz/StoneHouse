import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const escapeXml = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function launchAgent(id, node, script) {
  const label = 'cn.stonehousedesk.assistant-files.' + id;
  const args = [node, script, 'watch', id].map((v) => '<string>' + escapeXml(v) + '</string>').join('');
  return {
    label,
    xml:
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0"><dict><key>Label</key><string>' +
      label +
      '</string><key>ProgramArguments</key><array>' +
      args +
      '</array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ThrottleInterval</key><integer>60</integer></dict></plist>\n',
  };
}

export async function startup(id, script, enable) {
  if (!/^fg_[0-9a-z]{26}$/.test(id)) throw new Error('grant');
  if (process.platform === 'darwin') {
    const { label, xml } = launchAgent(id, process.execPath, script);
    const dir = join(homedir(), 'Library', 'LaunchAgents');
    const path = join(dir, label + '.plist');
    const domain = 'gui/' + process.getuid();
    const target = domain + '/' + label;
    const ctl = (args) => spawnSync('/bin/launchctl', args, { stdio: 'ignore', timeout: 15000 }).status;
    if (!enable) {
      if (ctl(['print', target]) === 0 && ctl(['bootout', target]) !== 0) throw new Error('launch agent removal');
      await unlink(path).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      return;
    }
    await mkdir(dir, { recursive: true });
    try {
      await writeFile(path, xml, { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if (e.code !== 'EEXIST' || (await readFile(path, 'utf8')) !== xml) throw e;
    }
    if (ctl(['print', target]) !== 0 && ctl(['bootstrap', domain, path]) !== 0)
      throw new Error('launch agent installation');
    return;
  }
  if (process.platform !== 'win32') throw new Error('unsupported platform');
  const options = { node: process.execPath, script, id, taskName: 'StoneHouse-AssistantFiles-' + id };
  const action = enable
    ? [
        '$userName=[Security.Principal.WindowsIdentity]::GetCurrent().Name',
        "$act=New-ScheduledTaskAction -Execute $p.node -Argument ('\"' + $p.script + '\" watch ' + $p.id)",
        '$trigger=New-ScheduledTaskTrigger -AtLogOn -User $userName',
        '$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)',
        'Register-ScheduledTask -TaskName $p.taskName -Action $act -Trigger $trigger -Settings $settings -User $userName -RunLevel Limited -Force | Out-Null',
        'Start-ScheduledTask -TaskName $p.taskName',
      ]
    : [
        '$job=Get-ScheduledTask -TaskName $p.taskName -ErrorAction SilentlyContinue',
        'if($job){$job | Stop-ScheduledTask; $job | Unregister-ScheduledTask -Confirm:$false}',
      ];
  const ps = [
    "$ErrorActionPreference='Stop'",
    '$p=([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json)',
    ...action,
  ].join('; ');
  const proc = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    input: Buffer.from(JSON.stringify(options)).toString('base64'),
    timeout: 30000,
    windowsHide: true,
  });
  if (proc.status !== 0 || proc.error) throw new Error('scheduled task');
}
