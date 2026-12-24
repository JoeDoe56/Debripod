(function(){
  // Browsers refuse passkeys on an IP address. On this computer, localhost is
  // the same server, so switch before a one-time token is spent here.
  const host = window.location.hostname;
  if(/^127(\.\d{1,3}){3}$/.test(host) || host === "[::1]"){
    const url = new URL(window.location.href);
    url.hostname = "localhost";
    window.location.replace(url.href);
    return;
  }
  const isIpAddress = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");

  function b64urlToBuffer(value){
    let text = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
    while(text.length % 4) text += "=";
    const raw = atob(text);
    const out = new Uint8Array(raw.length);
    for(let index = 0; index < raw.length; index += 1) out[index] = raw.charCodeAt(index);
    return out.buffer;
  }

  function bufferToB64url(buffer){
    const bytes = new Uint8Array(buffer || new ArrayBuffer(0));
    let text = "";
    for(const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function publicKeyFromServer(options){
    const out = Object.assign({}, options || {});
    out.challenge = b64urlToBuffer(out.challenge);
    if(Array.isArray(out.allowCredentials)){
      out.allowCredentials = out.allowCredentials.map((item)=>Object.assign({}, item, {id:b64urlToBuffer(item.id)}));
    }
    return out;
  }

  function credentialToJSON(credential){
    return {
      id: credential.id,
      rawId: bufferToB64url(credential.rawId),
      type: credential.type,
      response: {
        clientDataJSON: bufferToB64url(credential.response.clientDataJSON),
        authenticatorData: bufferToB64url(credential.response.authenticatorData),
        signature: bufferToB64url(credential.response.signature),
        userHandle: credential.response.userHandle ? bufferToB64url(credential.response.userHandle) : null
      }
    };
  }

  const form = document.getElementById("loginForm");
  const passkeyButton = document.getElementById("passkeyBtn");
  const passkeyState = document.getElementById("passkeyState");
  const errorNode = document.getElementById("authError");
  let bootstrap = null;

  function pending(active){
    form.classList.toggle("passkey-pending", !!active);
    passkeyState.classList.toggle("active", !!active);
    passkeyButton.disabled = !!active;
  }

  async function signInWithPasskey(automatic){
    pending(true);
    try{
      const optionResponse = await fetch("/api/auth/passkey/login/options", {method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"});
      const options = await optionResponse.json();
      if(!options.available) return false;
      if(!optionResponse.ok || !options.ok) throw new Error(options.error || "Passkey sign in is not available.");
      const credential = await navigator.credentials.get({publicKey:publicKeyFromServer(options.publicKey)});
      const verifyResponse = await fetch("/api/auth/passkey/login/verify", {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({challenge_id:options.challenge_id, credential:credentialToJSON(credential)})
      });
      const verified = await verifyResponse.json();
      if(!verifyResponse.ok || !verified.ok) throw new Error(verified.error || "Passkey sign in failed.");
      window.location.replace(bootstrap.next_url || "/");
      return true;
    }catch(error){
      if(!automatic || (error && error.name !== "NotAllowedError")) errorNode.textContent = error && error.message ? error.message : String(error);
      return false;
    }finally{
      pending(false);
    }
  }

  form.addEventListener("submit", async function(event){
    if(bootstrap && bootstrap.setup) return;
    event.preventDefault();
    errorNode.textContent = "";
    const token = String(document.getElementById("tokenInput").value || "").trim();
    try{
      const response = await fetch("/api/auth/token/verify", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({token:token})});
      const js = await response.json();
      if(!response.ok || !js.ok) throw new Error(js.error || "That token is not valid.");
      window.location.replace("/");
    }catch(error){
      errorNode.textContent = error && error.message ? error.message : String(error);
    }
  });

  (async ()=>{
    const mode = location.pathname === "/setup" ? "setup" : (location.pathname === "/account/create" ? "create" : "login");
    const response = await fetch("/api/auth/bootstrap?mode=" + encodeURIComponent(mode) + "&next=" + encodeURIComponent(new URLSearchParams(location.search).get("next") || "/"));
    bootstrap = await response.json();
    if(!response.ok || !bootstrap.ok) throw new Error(bootstrap.error || "Could not load authentication settings.");
    document.title = bootstrap.title + " - DebriPod";
    document.getElementById("authTitle").textContent = bootstrap.title;
    document.getElementById("authSubtitle").textContent = bootstrap.subtitle;
    document.getElementById("csrfToken").value = bootstrap.csrf_token;
    document.getElementById("submitButton").textContent = bootstrap.button;
    form.action = bootstrap.action;
    const setup = !!bootstrap.setup;
    document.getElementById("tokenInput").autocomplete = "one-time-code";
    // Setup/create ask for a username; login asks only for a token (or a passkey).
    // A hidden required field would block the token form before any script runs.
    const usernameInput = document.getElementById("usernameInput");
    usernameInput.required = setup;
    document.getElementById("usernameLabel").style.display = setup ? "" : "none";
    document.getElementById("tokenLabel").style.display = setup ? "none" : "";
    if(!setup) document.getElementById("tokenInput").focus();
    errorNode.textContent = bootstrap.error || "";
    if(!window.isSecureContext){
      errorNode.textContent = "Passkeys need a secure connection (HTTPS or localhost). Open DebriPod over its HTTPS address to sign in with a passkey.";
    }else if(isIpAddress){
      errorNode.textContent = "Passkeys don't work on an IP address. Open DebriPod by its name, such as its Tailscale HTTPS address.";
    }
    const supported = !!(window.PublicKeyCredential && navigator.credentials && bootstrap.passkey && !isIpAddress);
    passkeyButton.hidden = !supported;
    passkeyButton.addEventListener("click", ()=>signInWithPasskey(false));
    // Right after logout, wait for the user to tap the button instead of
    // signing straight back in with the device's passkey.
    const justLoggedOut = new URLSearchParams(location.search).has("logged_out");
    if(supported && !justLoggedOut) signInWithPasskey(true);
  })().catch((error)=>{ errorNode.textContent = error && error.message ? error.message : "Could not load authentication settings."; });
})();
