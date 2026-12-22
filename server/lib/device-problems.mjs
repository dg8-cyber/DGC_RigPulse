// What each Device Manager error code means and what to do about it, in plain words. Based on Microsoft's
// list: https://support.microsoft.com/windows/error-codes-in-device-manager-in-windows-524e9e89-4dee-8883-0afa-6bca0456324e
const RESTART = 'Restart the PC.';
const UPDATE = "Get its driver from Windows Update or the maker's website.";
const REINSTALL = "Reinstall its driver from Windows Update or the maker's website.";
const RECONNECT = 'Unplug it and plug it back in, or restart the PC.';
const ASK_MAKER = 'Ask the maker of the device for help.';
const orElse = (step) => `If that doesn't help, ${step.charAt(0).toLowerCase()}${step.slice(1)}`;

const DEVICE_PROBLEMS = {
  1: ['It is not set up correctly.', UPDATE],
  3: ['Its driver may be damaged, or the PC is low on memory.', `Close some apps and restart the PC. ${orElse(REINSTALL)}`],
  9: ['Windows does not recognize this hardware.', ASK_MAKER],
  10: ['It cannot start.', `${RESTART} ${orElse(UPDATE)}`],
  12: ['It needs something that another device is already using.', 'Turn off or unplug a device you do not need, then restart the PC.'],
  14: ['It needs a restart before it works properly.', RESTART],
  16: ['Windows only knows part of its settings.', 'Open it in Device Manager and look at its Resources tab.'],
  18: ['Its driver has to be installed again.', REINSTALL],
  19: ['Its settings in Windows are incomplete or damaged.', REINSTALL],
  21: ['Windows is still removing it.', 'Wait a few seconds and refresh. If it stays, restart the PC.'],
  22: ['It is turned off in Device Manager.', 'That is fine if you did it on purpose. If not, turn it back on there.'],
  24: ['It is not connected properly, not working, or missing a driver.', `Check its connection. ${orElse(UPDATE)}`],
  28: ['It has no driver.', "Get one from Windows Update or the maker's website."],
  29: ["It is turned off in the PC's startup settings (BIOS).", 'Turn it on in the BIOS if you want to use it.'],
  31: ['Windows cannot load its driver.', UPDATE],
  32: ['Its driver is turned off. Another driver may be doing the work.', `Nothing to do if the device works. ${orElse(REINSTALL)}`],
  33: ['Windows cannot work out what it needs.', ASK_MAKER],
  34: ['Windows cannot set it up by itself.', "Follow the setup steps from the device's maker."],
  35: ["The PC's startup software (BIOS) is missing information about it.", 'Ask the maker of your PC for a BIOS update.'],
  36: ["It does not match the PC's startup settings (BIOS).", 'Ask the maker of your PC which BIOS setting to change.'],
  37: ['Its driver could not start.', REINSTALL],
  38: ['An old copy of its driver is still running.', RESTART],
  39: ['Its driver is damaged or missing.', REINSTALL],
  40: ['Its driver is not set up correctly in Windows.', REINSTALL],
  41: ['Its driver works, but Windows cannot find the device.', `Check its connection. ${orElse(REINSTALL)}`],
  42: ['Windows sees the same device twice.', RESTART],
  43: ['It reported a fault, so Windows stopped it.', `${RECONNECT} ${orElse(UPDATE)}`],
  44: ['An app or service turned it off.', RESTART],
  45: ['It is not connected right now.', 'Nothing to do, unless it should be connected.'],
  46: ['Windows is shutting down.', 'It should work again after the next start.'],
  47: ['It was ejected but is still plugged in.', RECONNECT],
  48: ['Windows blocks its driver, because that driver is known to cause problems.', "Get a newer driver from the maker's website."],
  49: ['Windows has no room left to add devices.', 'Uninstall devices you no longer use in Device Manager.'],
  50: ['Windows cannot apply all of its settings.', REINSTALL],
  51: ['It is waiting for another device to start.', 'Fix the other devices in this list first, then restart the PC.'],
  52: ['Windows cannot confirm that its driver is genuine, so it is blocked.', REINSTALL],
  53: ['It is reserved for Windows debugging tools.', 'Nothing to do, unless you need the device.'],
  54: ['It failed and is starting again.', 'Wait a moment and refresh. If it stays, restart the PC.'],
  56: ['Windows is still setting it up.', 'Wait a moment and refresh. If it stays, restart the PC.'],
};

export function describeDeviceProblem(errorCode) {
  const [meaning, nextStep] = DEVICE_PROBLEMS[errorCode] ?? [
    'Windows reports a problem with it.',
    'Open it in Device Manager to see the details.',
  ];
  return { meaning, nextStep };
}
