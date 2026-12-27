// ============================================================================
// One place that decides which browser the checks drive (V0.65).
//
//   const { launch } = require('./lib/browser.js');
//   const browser = await launch({ args: [...] });
//
// Order: CHROMIUM / CHROME / PUPPETEER_EXECUTABLE_PATH if set · this repo's
// cloud image · a Chrome, Chromium, Edge or Brave already installed on the
// machine · the "Chrome for Testing" puppeteer downloaded for itself.
//
// WHY the installed one comes first: puppeteer downloads the NEWEST Chrome for
// Testing whatever the machine is. Chrome 151 and later need macOS 13, so on
// macOS 12 that download aborts before its first line of code, and macOS puts
// a crash report on the screen in the middle of a deploy, once for every
// check. The Chrome in /Applications is one that runs there. A download the
// system is known to be too old for is not even started.
//
// No browser that starts = exit 2, which the deploy wizard reports as "could
// not run here": never as a pass, and never as a broken level.
// ============================================================================
const fs = require('fs'), os = require('os'), path = require('path');

const skip = (why) => { console.log('SKIPPED — ' + why); process.exit(2); };

let puppeteer = null;
for (const m of [process.env.PUPPETEER, 'puppeteer', 'puppeteer-core', '/tmp/node_modules/puppeteer'].filter(Boolean)) {
  try { puppeteer = require(m); break; } catch (e) { /* next */ }
}

// macOS 13 is Darwin 22. The first Chrome that will not start below it is 151.
function tooNewForThisMac(file, platform = process.platform, release = os.release()) {
  if (platform !== 'darwin' || parseInt(release, 10) >= 22) return false;
  const v = /(\d{2,})\.\d+\.\d+\.\d+/.exec(file);
  return !!v && +v[1] >= 151;
}
async function candidates() {
  const out = [process.env.CHROMIUM, process.env.CHROME, process.env.PUPPETEER_EXECUTABLE_PATH, '/opt/pw-browsers/chromium'];
  if (process.platform === 'darwin') {
    for (const base of ['/Applications', path.join(os.homedir(), 'Applications')])
      for (const app of ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'])
        out.push(path.join(base, app + '.app', 'Contents', 'MacOS', app));
  } else if (process.platform === 'win32') {
    for (const base of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean))
      out.push(path.join(base, 'Google/Chrome/Application/chrome.exe'), path.join(base, 'Microsoft/Edge/Application/msedge.exe'));
  } else out.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  const found = [...new Set(out.filter(Boolean))].filter(f => fs.existsSync(f));
  // (a promise in newer puppeteers, a string in older ones; -core has none)
  try { const own = puppeteer && await puppeteer.executablePath(); if (own && fs.existsSync(own) && !tooNewForThisMac(own)) found.push(own); } catch (e) { /* none downloaded */ }
  return found;
}
async function launch(opts = {}) {
  if (!puppeteer) skip('puppeteer not installed (npm install --no-save puppeteer to run this)');
  const tried = [];
  for (const executablePath of await candidates()) {
    try { return await puppeteer.launch({ ...opts, executablePath }); }
    catch (e) { tried.push(path.basename(executablePath) + ': ' + String(e.message).split('\n')[0]); }
  }
  return skip(tried.length ? 'no browser on this machine would start (' + tried.join('; ') + ')'
    : 'no browser found that runs on this machine (install Google Chrome, or set CHROME=/path/to/it)');
}
module.exports = { puppeteer, launch, candidates, tooNewForThisMac };
