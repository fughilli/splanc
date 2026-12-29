var e=`touch_tap`;function t(t){let n=(t??``).trim();return/^[A-Za-z_][A-Za-z0-9_]{0,23}$/.test(n)?n:e}function n(e){return!Number.isInteger(e.gpio)||e.gpio<0||e.gpio>30?`pick a GPIO (0-30)`:e.mode!==0&&e.mode!==1?`unknown mode`:null}function r(e){let r=n(e);if(r)throw Error(`touch driver: ${r}`);let i=t(e.exportName),a=e.activeLow?1:2,o=+!e.activeLow,s=e.mode===1,c=s?`  armed = 1.0;`:`  if (stable < 0.5) {
    armed = 1.0;
  }`;return`// Touch sensor module (TTP223) on GPIO ${e.gpio}: ${e.activeLow?`active-low`:`active-high`}, ${s?`toggle`:`momentary`}.
// The canonical driver (docs/design/lamp-power.md). The app and the agent fill
// in the same template (web/src/power/touchDriver.ts touchDriverSource()); with
// the defaults (GPIO 3, active-high, momentary, "touch_tap") it must produce
// exactly this file (//web:power_test checks).
//
// poll() every ~10 ms: configures the pin once (input, pull toward idle so an
// unwired module never reads as a touch), ignores the first 1 s (the TTP223
// recalibrates for ~0.5 s after power-up), debounces (25 ms), ignores a "touched" level until
// it has been seen released (wrong polarity never fires), and fires the trigger
// on each press (momentary) or on every change of OUT (toggle / self-lock).
// A 150 ms lockout merges a bouncy press. Timers accumulate \`dt\`.
export trigger ${i};

state float configured;
state float uptime;      // s since the driver started
state float stable;      // debounced level: 1 = touched
state float raw;         // last raw level
state float held;        // s the raw level has been unchanged
state float armed;       // 1 once seen released
state float since_fire;  // s since the last fire

void poll() {
  if (configured < 0.5) {
    // Input, pull-down (idle low). Retried each poll until the host applies it.
    if (gpio_mode(${e.gpio}, ${a}) == 1) {
      configured = 1.0;
    }
    since_fire = 10.0;
  }
  uptime = uptime + dt;
  since_fire = since_fire + dt;
  float touched = 0.0;
  if (gpio_read(${e.gpio}) == ${o}) {
    touched = 1.0;
  }
  if (touched != raw) {
    raw = touched;
    held = 0.0;
  } else {
    held = held + dt;
  }
  if (uptime < 1.0) {
    // Calibrating: follow the level, never fire.
    stable = raw;
    armed = 0.0;
    return;
  }
  if (raw != stable && held >= 0.025) {
    stable = raw;
    if (armed > 0.5 && since_fire >= 0.15${s?``:` && stable > 0.5`}) {
      fire(${i});
      since_fire = 0.0;
    }
  }
${c}
}
`}var i=class extends Error{detail;constructor(e,t){super(e),this.detail=t,this.name=`DriverSetupError`}},a=`Try again in a moment.`;function o(e,t){let n=e instanceof Error?e.name:``,r=e?.code,i=t?` Until then the sensor you had is off; it comes back when the lamp restarts.`:``;return n===`RequestTimeoutError`?`The lamp didn't answer in time. Check that it's on and connected, then try again.${i}`:r===`no_memory`?`The lamp couldn't start the sensor. Restart the lamp, then try again.${i}`:r===`unsupported`||r===`not_a_driver`||r===`bad_fxb`||r===`driver_too_large`?`This lamp's firmware can't run this sensor. Update the lamp from its device sheet, then try again.${i}`:r===`no_bus`?`The sensor's pin is in use by something else on the lamp. Pick another pin and try again.${i}`:e instanceof Error&&/not connected|disconnected|closed/i.test(e.message)?`The lamp disconnected. Reconnect it, then try again.`:`The lamp couldn't start the sensor. ${a}${i}`}async function s(e,n,s){let c=await n(r(s));if(!c.ok)throw new i(`The app couldn't prepare the sensor program. Reload the app, then try again.`,Error(c.error?`driver doesn't compile: ${c.error}`:`driver doesn't compile`));let l=!1;try{l=e.getDriverState?(await e.getDriverState()).running:!1}catch{}let u;try{u=await e.submitDriver(c.bytecode,10)}catch(e){throw new i(o(e,l),e)}if(!u.running)throw new i(`The lamp took the sensor but didn't start it. ${a}`,Error(`the lamp didn't start the driver`));let d=t(s.exportName);try{await e.setPowerConfig({toggleTrigger:d})}catch(e){throw new i(`The sensor is running, but the lamp didn't link it to its power. ${a}`,e)}return{trigger:d}}function c(e,t){let n=e.find(e=>e.name===t);return n&&n.value.length>0?n.value[0]??null:null}export{c as a,s as i,i as n,t as o,o as r,e as t};