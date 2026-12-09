/* ============================================================================
   password.js — password rules, strength and the mock digest.

   The hashing here exists only so the mock never keeps a plaintext password in
   localStorage. It is NOT a security control: a single fixed salt and one pass
   of SHA-256 would be wrong on a server. The real backend hashes with bcrypt or
   argon2, per-user salt, and this file stops being used the moment
   CONFIG.USE_MOCKS is false.
   ========================================================================== */
window.Password = (function () {
  "use strict";
  const SALT = "routeflow-mock-v1";

  async function digest(plain) {
    const text = SALT + String(plain);
    if (window.crypto && crypto.subtle && window.isSecureContext) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
    /* Not a secure context (plain http on a LAN address). Mock-only fallback so
       the demo still runs; never ships to a real auth path. */
    let h1 = 0x811c9dc5, h2 = 0x1000193;
    for (let i = 0; i < text.length; i++) {
      h1 = (h1 ^ text.charCodeAt(i)) >>> 0; h1 = (h1 * 16777619) >>> 0;
      h2 = (h2 + text.charCodeAt(i) * (i + 7)) >>> 0;
    }
    return "fallback-" + h1.toString(16) + h2.toString(16);
  }

  /* Rules shown to the user before they submit, and checked again on submit. */
  function check(pw) {
    const issues = [];
    if (!pw || pw.length < 10) issues.push("at least 10 characters");
    if (!/[a-z]/.test(pw || "")) issues.push("a lower-case letter");
    if (!/[A-Z]/.test(pw || "")) issues.push("an upper-case letter");
    if (!/\d/.test(pw || "")) issues.push("a number");
    if (/^(password|routeflow|12345678)/i.test(pw || "")) issues.push("something less guessable");
    return { ok: issues.length === 0, issues };
  }

  function strength(pw) {
    if (!pw) return 0;
    let s = Math.min(4, Math.floor(pw.length / 4));
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
    if (/\d/.test(pw)) s++;
    if (/[^\w\s]/.test(pw)) s++;
    return Math.min(4, Math.round(s * 0.6));
  }

  /* A temporary password the admin reads out once. Avoids look-alike glyphs. */
  function temporary() {
    const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", lower = "abcdefghijkmnpqrstuvwxyz";
    const digits = "23456789", all = upper + lower + digits;
    const pick = set => set[Math.floor(Math.random() * set.length)];
    let out = pick(upper) + pick(lower) + pick(digits);
    for (let i = 0; i < 9; i++) out += pick(all);
    return out.split("").sort(() => Math.random() - 0.5).join("");
  }

  /* Attaches a show/hide button and an optional strength meter to an input. */
  function wire(input, opts) {
    opts = opts || {};
    const wrap = input.parentElement;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "peek";
    btn.setAttribute("aria-label", "Show password");
    btn.innerHTML = UI.icon("eye", 15);
    wrap.classList.add("pwfield");
    wrap.insertBefore(btn, input.nextSibling);
    btn.addEventListener("click", () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      btn.innerHTML = UI.icon(show ? "x" : "eye", 15);
      input.focus();
    });
    if (opts.meter) {
      const meter = document.createElement("div");
      meter.className = "pwmeter";
      meter.innerHTML = '<i></i><i></i><i></i><i></i><span></span>';
      wrap.appendChild(meter);
      const paint = () => {
        const s = strength(input.value);
        Array.from(meter.querySelectorAll("i")).forEach((bar, i) => bar.classList.toggle("on", i < s));
        const res = check(input.value);
        meter.querySelector("span").textContent = input.value
          ? (res.ok ? "Strong enough" : "Needs " + res.issues.join(", "))
          : "At least 10 characters, upper and lower case, and a number";
      };
      input.addEventListener("input", paint);
      paint();
    }
  }

  return { digest, check, strength, temporary, wire };
})();
