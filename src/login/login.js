(function () {
  const ORIGIN = window.DESKTOP.origin;
  const BASE = ORIGIN + "/__desktop/";
  const route = location.pathname.slice("/__desktop/".length);
  const params = new URLSearchParams(location.search);
  const $ = (id) => document.getElementById(id);

  let clerk = null;
  let secondStrategy = "totp";
  let primaryStrategy = "totp";
  let secondFactors = [];
  let resendAt = 0;

  function show(screenId) {
    for (const el of document.querySelectorAll(".desk-screen")) {
      el.hidden = el.id !== "screen-" + screenId;
    }
    setError(null);
    const first = document.querySelector("#screen-" + screenId + " input:not([type=checkbox])");
    if (first) first.focus();
  }

  function setError(text) {
    const el = $("desk-error");
    el.textContent = text || "";
    el.hidden = !text;
  }

  function setBusy(busy) {
    for (const el of document.querySelectorAll(".desk-screen button, .desk-screen input")) {
      el.disabled = busy;
    }
    if (!busy) syncLegal();
  }

  function syncLegal() {
    $("signup-submit").disabled = !$("signup-legal").checked;
  }

  function clerkMessage(err, fallback) {
    const first = err && err.errors && err.errors[0];
    const text = (first && (first.longMessage || first.message)) || fallback;
    return text.charAt(0).toLowerCase() + text.slice(1);
  }

  async function loadClerk() {
    const res = await fetch("/", { credentials: "omit", cache: "no-store" });
    const html = await res.text();
    const key = (html.match(/data-clerk-publishable-key="([^"]+)"/) || [])[1];
    const src = (html.match(/src="([^"]*clerk\.browser\.js)"/) || [])[1];
    if (!key || !src) throw new Error("missing clerk config");
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.crossOrigin = "anonymous";
      script.setAttribute("data-clerk-publishable-key", key);
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
    await window.Clerk.load();
    clerk = window.Clerk;
    return clerk;
  }

  async function finish() {
    setBusy(true);
    try {
      const token = await clerk.session.getToken();
      const res = await fetch("/clerk-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        await clerk.signOut(() => {}).catch(() => {});
        setBusy(false);
        show("signin");
        setError(data.error || "could not sign you in");
        return;
      }
      location.href = "/";
    } catch {
      setBusy(false);
      show("signin");
      setError("network error, try again");
    }
  }

  async function activate(sessionId) {
    await clerk.setActive({ session: sessionId });
    await finish();
  }

  async function handleSignIn(signIn) {
    if (signIn.status === "complete") return activate(signIn.createdSessionId);
    if (signIn.status === "needs_second_factor" || signIn.status === "needs_client_trust") {
      secondFactors = signIn.supportedSecondFactors || [];
      const primary = ["totp", "phone_code", "email_code"].find((s) => secondFactors.some((f) => f.strategy === s));
      primaryStrategy = primary || "backup_code";
      try {
        await setSecondStrategy(primaryStrategy);
      } catch (err) {
        setBusy(false);
        show("second");
        setError(clerkMessage(err, "couldn't send a code"));
        return;
      }
      setBusy(false);
      show("second");
      return;
    }
    setBusy(false);
    setError("this sign-in method isn't supported in the app yet");
  }

  async function handleSignUp(signUp) {
    if (signUp.status === "complete") return activate(signUp.createdSessionId);
    setBusy(false);
    if (signUp.unverifiedFields && signUp.unverifiedFields.includes("email_address")) {
      $("verify-email").textContent = signUp.emailAddress || "your email";
      show("verify");
      return;
    }
    if (signUp.status === "missing_requirements") {
      const missing = signUp.missingFields || [];
      if (missing.length === 0 || missing.every((f) => f === "username" || f === "legal_accepted")) {
        $("username-legal-row").hidden = !missing.includes("legal_accepted");
        show("username");
        return;
      }
      setError("missing " + missing[0].replace(/_/g, " "));
    }
  }

  const SECOND_HINTS = {
    totp: "enter the code from your authenticator app",
    phone_code: "enter the code we texted you",
    email_code: "enter the code we emailed you",
    backup_code: "enter one of your backup codes",
  };
  const SECOND_TOGGLES = {
    totp: "use your authenticator app",
    phone_code: "text me a code instead",
    email_code: "email me a code instead",
  };

  async function setSecondStrategy(strategy) {
    const factor = secondFactors.find((f) => f.strategy === strategy);
    if (factor && (strategy === "phone_code" || strategy === "email_code")) {
      const prepare = { strategy };
      if (factor.phoneNumberId) prepare.phoneNumberId = factor.phoneNumberId;
      if (factor.emailAddressId) prepare.emailAddressId = factor.emailAddressId;
      await clerk.client.signIn.prepareSecondFactor(prepare);
    }
    secondStrategy = strategy;
    const backup = strategy === "backup_code";
    const hasBackup = secondFactors.some((f) => f.strategy === "backup_code");
    $("second-hint").textContent = SECOND_HINTS[strategy];
    $("second-code").placeholder = backup ? "backup code" : "123456";
    $("second-code").inputMode = backup ? "text" : "numeric";
    $("second-toggle").textContent = backup ? SECOND_TOGGLES[primaryStrategy] || "" : "use a backup code";
    $("second-toggle").parentElement.hidden = backup ? primaryStrategy === "backup_code" : !hasBackup;
    $("second-code").value = "";
  }

  async function refreshOnline() {
    try {
      const res = await fetch("/online", { cache: "no-store" });
      if (!res.ok) throw new Error();
      const { count } = await res.json();
      $("desk-online-count").textContent = count + (count === 1 ? " person" : " people") + " chatting right now";
      $("desk-online").hidden = !(count > 0);
    } catch {
      $("desk-online").hidden = true;
    }
  }

  function bindMain() {
    for (const link of document.querySelectorAll("[data-show]")) {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        show(link.dataset.show);
      });
    }

    for (const button of document.querySelectorAll(".desk-oauth")) {
      button.addEventListener("click", () => {
        setError(null);
        setBusy(true);
        window.open(BASE + "oauth?strategy=" + encodeURIComponent(button.dataset.strategy));
      });
    }

    window.addEventListener("desktop-oauth-cancelled", () => setBusy(false));

    $("signup-legal").addEventListener("change", syncLegal);

    $("screen-signin").addEventListener("submit", async (e) => {
      e.preventDefault();
      setError(null);
      setBusy(true);
      try {
        const signIn = await clerk.client.signIn.create({
          identifier: $("signin-identifier").value.trim(),
          password: $("signin-password").value,
        });
        await handleSignIn(signIn);
      } catch (err) {
        setBusy(false);
        setError(clerkMessage(err, "could not sign you in"));
      }
    });

    $("second-toggle").addEventListener("click", async (e) => {
      e.preventDefault();
      setError(null);
      try {
        await setSecondStrategy(secondStrategy === "backup_code" ? primaryStrategy : "backup_code");
      } catch (err) {
        setError(clerkMessage(err, "couldn't send a code"));
      }
      $("second-code").focus();
    });

    $("screen-second").addEventListener("submit", async (e) => {
      e.preventDefault();
      setError(null);
      setBusy(true);
      try {
        const signIn = await clerk.client.signIn.attemptSecondFactor({
          strategy: secondStrategy,
          code: $("second-code").value.trim(),
        });
        await handleSignIn(signIn);
      } catch (err) {
        setBusy(false);
        setError(clerkMessage(err, "that code didn't work"));
      }
    });

    $("screen-signup").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!$("signup-legal").checked) return;
      setError(null);
      setBusy(true);
      try {
        const signUp = await clerk.client.signUp.create({
          emailAddress: $("signup-email").value.trim(),
          username: $("signup-username").value.trim(),
          password: $("signup-password").value,
          legalAccepted: true,
        });
        if (signUp.unverifiedFields && signUp.unverifiedFields.includes("email_address")) {
          await signUp.prepareEmailAddressVerification({ strategy: "email_code" });
          resendAt = Date.now() + 30000;
        }
        await handleSignUp(signUp);
      } catch (err) {
        setBusy(false);
        setError(clerkMessage(err, "could not create your account"));
      }
    });

    $("screen-verify").addEventListener("submit", async (e) => {
      e.preventDefault();
      setError(null);
      setBusy(true);
      try {
        const signUp = await clerk.client.signUp.attemptEmailAddressVerification({
          code: $("verify-code").value.trim(),
        });
        await handleSignUp(signUp);
      } catch (err) {
        setBusy(false);
        setError(clerkMessage(err, "that code didn't work"));
      }
    });

    $("verify-resend").addEventListener("click", async (e) => {
      e.preventDefault();
      const wait = Math.ceil((resendAt - Date.now()) / 1000);
      if (wait > 0) {
        setError("you can resend in " + wait + "s");
        return;
      }
      setError(null);
      try {
        await clerk.client.signUp.prepareEmailAddressVerification({ strategy: "email_code" });
        resendAt = Date.now() + 30000;
        setError("new code sent");
      } catch (err) {
        setError(clerkMessage(err, "couldn't send a new code"));
      }
    });

    $("screen-username").addEventListener("submit", async (e) => {
      e.preventDefault();
      const needsLegal = !$("username-legal-row").hidden;
      if (needsLegal && !$("username-legal").checked) {
        setError("please accept the terms and privacy policy");
        return;
      }
      setError(null);
      setBusy(true);
      try {
        const update = { username: $("username-value").value.trim() };
        if (needsLegal) update.legalAccepted = true;
        const signUp = await clerk.client.signUp.update(update);
        await handleSignUp(signUp);
      } catch (err) {
        setBusy(false);
        setError(clerkMessage(err, "couldn't save that username"));
      }
    });
  }

  async function startMain() {
    bindMain();
    refreshOnline();
    setInterval(refreshOnline, 30000);
    try {
      await loadClerk();
    } catch {
      show("signin");
      setBusy(true);
      setError("couldn't load sign-in, please restart the app");
      return;
    }
    if (params.has("signedout")) {
      if (clerk.user) await clerk.signOut(() => {});
      $("desk-signedout").hidden = false;
      history.replaceState({}, "", location.pathname);
      show("signin");
      return;
    }
    if (clerk.session) return finish();
    if (params.has("oauth")) {
      history.replaceState({}, "", location.pathname);
      const { signIn, signUp } = clerk.client;
      if (signUp && signUp.status === "missing_requirements") return handleSignUp(signUp);
      if (signIn && signIn.status === "needs_second_factor") return handleSignIn(signIn);
    }
    show("signin");
  }

  function popupMessage(title, hint) {
    $("popup-title").textContent = title;
    $("popup-hint").textContent = hint || "";
    show("popup");
  }

  async function startPopup() {
    document.querySelector(".desk-panel").hidden = true;
    $("screen-popup").appendChild($("clerk-captcha"));
    popupMessage("connecting…");
    const done = BASE + "oauth-done";
    try {
      await loadClerk();
      if (route === "oauth") {
        const strategy = params.get("strategy");
        if (strategy !== "oauth_github" && strategy !== "oauth_custom_hack_club") throw new Error();
        await clerk.client.signIn.authenticateWithRedirect({
          strategy,
          redirectUrl: BASE + "sso-callback",
          redirectUrlComplete: done,
        });
        return;
      }
      if (route === "sso-callback") {
        await clerk.handleRedirectCallback({
          signInUrl: done,
          signUpUrl: done,
          signInFallbackRedirectUrl: done,
          signUpFallbackRedirectUrl: done,
          signInForceRedirectUrl: done,
          signUpForceRedirectUrl: done,
          continueSignUpUrl: done,
          firstFactorUrl: done,
          secondFactorUrl: done,
          resetPasswordUrl: done,
          verifyEmailAddressUrl: done,
          verifyPhoneNumberUrl: done,
        });
        return;
      }
      popupMessage("all done", "you can close this window");
    } catch (err) {
      popupMessage("something went wrong", clerkMessage(err, "close this window and try again"));
    }
  }

  if (route === "login") {
    startMain();
  } else {
    startPopup();
  }
})();
