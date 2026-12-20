// After npm run build:web, on the lead's machine with Node 26 on PATH:
// node_modules/.bin/electron scripts/check-web-page.cjs
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const profile = mkdtempSync(join(tmpdir(), "browser-only-"));
const output = resolve(process.env.AGENC_WEB_PICTURES || "out/web-pictures");
app.setPath("userData", profile);
app.commandLine.appendSwitch("disable-background-networking");
app.on("window-all-closed", () => {});
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));
let step = "initialization";
const windows = new Set();
const fixtureKey = "test-key-not-for-the-page";

async function open(address) {
  const origin = new URL(address).origin;
  const win = new BrowserWindow({
    show: true, useContentSize: true, width: 1440, height: 900,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
  });
  windows.add(win);
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.session.webRequest.onBeforeRequest((request, done) => {
    const url = new URL(request.url);
    done({ cancel: url.protocol !== "data:" && (url.origin !== origin || !!url.search) });
  });
  await win.loadURL(address);
  const js = code => wc.executeJavaScript(code, true);
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const has = text => 'document.body.innerText.includes(' + JSON.stringify(text) + ')';
  async function wait(predicate, label) {
    step = label;
    const until = Date.now() + 12000;
    while (Date.now() < until) {
      if (await js('Boolean(' + predicate + ')')) return;
      await delay(50);
    }
    throw new Error("Page did not reach expected state");
  }
  async function click(selector, down = false) {
    await wait(query(selector) + '?.matches(":not(:disabled)")', selector);
    await js(query(selector) + (down ? '.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,cancelable:true}))' : '.click()'));
  }
  async function button(label) {
    const expression = 'Array.from(document.querySelectorAll("button")).find(b => b.innerText.trim() === ' +
      JSON.stringify(label) + ' && !b.disabled && !b.closest("[inert]"))';
    await wait(expression, label);
    await js(expression + ".click()");
  }
  async function input(value) {
    const field = query('.composer textarea[aria-label="Message"]');
    await wait(field + " && !" + field + ".disabled", "composer");
    await js('(() => {const e=' + field + '; e.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,' +
      JSON.stringify(value) + '); e.setSelectionRange(e.value.length,e.value.length); e.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText"}))})()');
    await wait(field + ".value === " + JSON.stringify(value), "typing");
  }
  async function send(text) {
    await input(text);
    await click('[aria-label="Send message"]');
  }
  async function settings(label, value) {
    await click('.select-trigger[aria-label="' + label + '"]');
    await click('.select-option[aria-label="' + value + '"]');
  }
  async function navigate(label) {
    if (await js('!!' + query('.app.sidebar-hidden'))) await click('[aria-label="Show the sidebar"]');
    await button(label);
  }
  async function picture(name, width = 1440) {
    step = name;
    win.setContentSize(width, width === 390 ? 844 : 900);
    await wait("window.innerWidth === " + width, name + " width");
    await js("document.fonts.ready.then(() => true)");
    // Give transitions time to start, then capture two frames after they settle.
    // Continuously animated indicators must not block a picture.
    await js(`(async () => {
      const end = Date.now() + 4000;
      const moving = () => document.getAnimations().some(animation =>
        animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime));
      do {
        await new Promise(resolve => setTimeout(resolve, Math.min(120, end - Date.now())));
      } while (moving() && Date.now() < end);
      if (moving()) throw new Error("Page is still moving after four seconds.");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return true;
    })()`);
    assert.ok(await js("document.documentElement.scrollWidth <= innerWidth && " +
      "[...document.querySelectorAll('.composer-row button,.permission-decision,.web-jobs a,.web-setting .select')]" +
      ".every(el=>{const b=el.getBoundingClientRect();return b.left>=-1&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1})"));
    const image = await wc.capturePage();
    assert.ok(!image.isEmpty());
    writeFileSync(join(output, name + "-" + width + ".png"), image.toPNG());
  }
  await wait("location.hash === '' && location.search === ''", "fragment removed");
  assert.ok(await js("typeof require === 'undefined' && typeof process === 'undefined' && !document.cookie && " +
    "Object.keys(window.agenc).sort().join(',') === 'clipboardWrite,platform,timeline'"));
  return { win, wait, js, query, has, click, button, input, send, settings, navigate, picture };
}

async function check() {
  const { fixture } = await import("./web-fixture.mjs");
  mkdirSync(output, { recursive: true });
  const box = await fixture(process.env.npm_node_execpath || "node", fixtureKey);
  try {
    const host = box.start();
    const address = await host.line();
    const page = await open(address);
    const { wait, js, query, has, click, navigate, button, input, send, settings, picture } = page;
    const idle = () => wait(query('[aria-label="Send message"]'), "idle composer");
    const back = () => click('[aria-label="Back to chat"]');
    await navigate("New chat");
    await input("@not");
    await wait(has("@notes.txt"), "file suggestions");
    await click('.composer-mention-menu [role="option"]', true);
    await wait(query(".composer textarea") + '.value.includes("notes.txt")', "file mention");
    const label = await js(query(".web-model") + ".innerText");
    await click(".web-model");
    await click(".mp-row:not(.selected)");
    await wait(query(".web-model") + ".innerText !== " + JSON.stringify(label), "model choice");
    await wait("!" + query(".mp-dialog"), "model applied");
    await send("hello");
    await wait(has("Answer for hello"), "reply");
    await idle();
    await navigate("New chat");
    await wait("!" + has("Answer for hello"), "fresh chat");
    await click(".session-item-main");
    await wait(has("Answer for hello"), "opened history");
    for (const [choice, result] of [[1, "Allowed"], [2, "Denied"]]) {
      await send("tool");
      await wait('document.querySelectorAll(".permission-decision").length === 2', "single permission");
      assert.ok(await js(has("Allow once") + " && !" + has("Allow for session")));
      await click(".permission-request-details");
      await wait(has("notes.txt"), "tool input");
      await picture("approval", choice === 1 ? 1440 : 390);
      await click('[data-permission-choice="' + choice + '"]');
      await wait(has(result), "tool decision");
      await idle();
    }
    await send("wait");
    await wait(query('[aria-label="Stop response"]') + " && " + has("Working"), "partial reply");
    await click('[aria-label="Stop response"]');
    await idle();
    await send("exit");
    await button("Start Core again");
    await wait(query(".composer textarea:not(:disabled)"), "Core restarted");
    await send("restart check");
    await wait(has("Answer for restart check"), "reply after restart");
    await idle();
    for (const timeline of [true, false]) {
      for (const theme of ["Light", "Dark"]) {
        await navigate("Appearance");
        await settings("Timeline", timeline ? "On" : "Off");
        await settings("App theme", theme);
        await wait("document.documentElement.classList.contains('tl-look') === " + timeline +
          " && document.documentElement.classList.contains('theme-dark') === " + (theme === "Dark"), "appearance");
        const tag = (timeline ? "timeline-" : "classic-") + theme.toLowerCase();
        await picture(tag + "-appearance", 390);
        await back();
        assert.ok(await js(`!document.querySelector('.composer-add,.session-menu-btn,[aria-label="Start Whisper"]')`));
        assert.ok(await js('![...document.querySelectorAll("button")].some(b=>/wallet|terminal|sign in|updater|open browser/i.test(b.innerText))'));
        await picture(tag + "-chat");
        await picture(tag + "-chat", 390);
        await navigate("Market");
        await wait(has("1.00 USDC"), "jobs");
        assert.ok(await js(query(".web-jobs bdi") + ".textContent === 'Review <strong>this file</strong>' && " +
          query(".web-jobs a") + ".href === 'https://agenc.ag/tasks/' + 'A'.repeat(43) && " +
          query(".web-section p a") + ".href === 'https://agenc.ag/desktop/agents.md' && " + query(".web-jobs time") + ".dateTime.startsWith('2099')"));
        await picture(tag + "-market");
        await picture(tag + "-market", 390);
        await back();
      }
    }
    const second = await open(new URL(address).origin);
    await second.button("Take over");
    await second.wait(second.query(".composer textarea:not(:disabled)"), "new page");
    await wait(has("Another page took over"), "previous page retired");
    host.child.stdin.end();
    assert.equal(await host.ended, 0);
    const noKey = box.start([], undefined, true);
    const guest = await open(await noKey.line());
    await guest.wait(guest.has("OPENAI_API_KEY"), "key guidance");
    await guest.navigate("Market");
    await guest.wait(guest.has("1.00 USDC"), "jobs without a key");
    noKey.child.stdin.end();
    assert.equal(await noKey.ended, 0);
  } finally {
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    await box.close();
  }
}

app.whenReady().then(check).then(() => {
  console.log("Browser checks passed. Pictures in " + output);
  app.quit();
}, error => {
  // Electron can include the full pairing URL in a navigation failure.
  let detail = String(error?.message ?? error).split(/[\r\n]/, 1)[0];
  if (error?.path) detail = detail.replaceAll(error.path, "[file]");
  detail = detail.replace(/(?:https?|file):\/\/\S+/gi, "[address]")
    .replace(/#[A-Za-z0-9_-]{43}/g, "#[hidden]").replaceAll(fixtureKey, "[hidden]");
  console.error("Browser check failed during " + step + ". " + detail.slice(0, 512));
  process.exitCode = 1;
  app.quit();
});
