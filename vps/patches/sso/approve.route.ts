// GET /api/auth/sso/approve — the "Sign in with Mailflare" page Post's apps open in the browser.
// Signed in already: one Continue. Not yet: sign in right here (password, then the 2-factor code), or on
// Mailflare's own page in another tab and come back. Continue sends a one-time code to the app's address.
import { getEnv } from "@/lib/cloudflare";
import { SSO_CLIENTS, ssoClient } from "@/lib/post-sso";
import { getOidcConfig } from "@/lib/auth/oidc/config";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

function page(title: string, body: string, script = ""): Response {
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${esc(title)}</title><style>
:root{color-scheme:light dark;--bg:#f6f8fc;--card:#fff;--fg:#202124;--muted:#5f6368;--line:#dadce0;--blue:#155dfc;--blue2:#1447e6;--soft:#eaf1fb;--err:#c5221f}
@media (prefers-color-scheme:dark){:root{--bg:#202124;--card:#292a2d;--fg:#e8eaed;--muted:#bdc1c6;--line:#3c4043;--soft:#303134;--err:#f28b82}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.5 Geist,"Segoe UI",system-ui,-apple-system,Roboto,sans-serif;padding:24px}
.card{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:24px;padding:32px}
.logo{width:56px;height:56px;border-radius:14px;display:block;margin:0 auto 16px}
h1{font-size:22px;font-weight:600;letter-spacing:-.01em;text-align:center;margin:0 0 6px}p{margin:0 0 16px;color:var(--muted);text-align:center}
.who{background:var(--soft);border-radius:14px;padding:12px 14px;margin:16px 0;text-align:center;color:var(--fg);font-weight:500;word-break:break-all}
label{display:block;font-size:13px;color:var(--muted);margin:12px 0 4px}input{width:100%;font:inherit;color:var(--fg);background:transparent;border:1px solid var(--line);border-radius:12px;padding:11px 13px}
input:focus{outline:2px solid var(--blue);outline-offset:-1px;border-color:transparent}
button{width:100%;font:inherit;font-weight:600;border:0;border-radius:999px;padding:12px 16px;margin-top:16px;cursor:pointer;background:var(--blue);color:#fff}
button:hover{background:var(--blue2)}button.ghost{background:transparent;color:var(--fg);border:1px solid var(--line);margin-top:10px}
button:disabled{opacity:.55;cursor:default}.err{color:var(--err);font-size:14px;text-align:center;min-height:21px;margin:12px 0 0}
.small{font-size:13px;text-align:center;margin-top:16px}.small a{color:var(--blue)}[hidden]{display:none!important}
</style></head><body><main class="card"><img class="logo" src="/icon-192.png" alt="" onerror="this.remove()">${body}</main>${script}</body></html>`;
	return new Response(html, {
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Frame-Options": "DENY",
			"Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
		},
	});
}

export async function GET(request: Request) {
	const env = getEnv();
	// Single sign-on (Pocket ID or another OpenID Connect provider), when the server has it turned on.
	const oidc = getOidcConfig(env);
	const q = new URL(request.url).searchParams;
	const clientId = q.get("client_id") ?? "";
	const redirectUri = q.get("redirect_uri") ?? "";
	const client = ssoClient(clientId, redirectUri);
	const codeChallenge = q.get("code_challenge") ?? "";
	if (!client || q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
		const known = SSO_CLIENTS[clientId]?.name;
		return page("Can't sign in", `<h1>Can't sign in</h1><p>${known ? esc(known) : "This app"} sent an incomplete sign-in request. Close this tab and try again from the app.</p>`);
	}
	const req = { clientId, redirectUri, codeChallenge, state: q.get("state") ?? "", deviceName: q.get("device_name") ?? "" };
	const body = `
<h1>Sign in to ${esc(client.name)}</h1>
<p>with your Mailflare account</p>
<section id="loading"><p>Checking your Mailflare sign-in…</p></section>
<section id="approve" hidden>
  <div class="who" id="who"></div>
  <p>${client.grants === "session" ? `${esc(client.name)} will be able to use your Mailflare Drive and apps. Signing out there ends it.` : client.grants === "dav" ? `${esc(client.name)} will be able to sync your calendars and contacts and use your Mailflare apps. It appears under Settings → App passwords, where you can remove it.` : `${esc(client.name)} will be able to read and send your mail and use your Mailflare apps. It appears under Settings → Devices, where you can remove it.`}</p>
  <button id="go">Continue</button><button class="ghost" id="cancel">Cancel</button>
</section>
<form id="signin" hidden>
  ${oidc ? `<button type="button" id="oidc">Continue with ${esc(oidc.label)}</button>
  <p class="small">A new tab opens. Sign in there, then come back to this one.</p>
  <p class="small" style="margin:16px 0 0">or with your password</p>` : ""}
  <label for="email">Email</label><input id="email" type="email" autocomplete="username" required>
  <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" required>
  <button>Sign in</button>
  <p class="small">Use a passkey? <a href="/login" target="_blank" rel="noopener">Sign in on Mailflare</a>, then <a href="#" id="recheck">come back here</a>.</p>
</form>
<form id="code" hidden>
  <label for="otp">Code from your authenticator app</label><input id="otp" inputmode="numeric" autocomplete="one-time-code" required>
  <button>Verify</button>
</form>
<p class="err" id="err" role="alert"></p>`;
	const script = `<script>
const R=${js(req)};const $=(id)=>document.getElementById(id);let challenge="";
const show=(id)=>{for(const s of ["loading","approve","signin","code"])$(s).hidden=s!==id;$("err").textContent="";};
const fail=(m)=>{$("err").textContent=m;document.querySelectorAll("button").forEach(b=>b.disabled=false);};
const back=(params)=>{const u=new URL(R.redirectUri);for(const[k,v]of Object.entries(params))u.searchParams.set(k,v);if(R.state)u.searchParams.set("state",R.state);location.replace(u.toString());};
async function check(){show("loading");try{const r=await fetch("/api/auth/me",{credentials:"same-origin",cache:"no-store"});if(r.ok){const j=await r.json();$("who").textContent=j.user&&j.user.email||"";show("approve");return;}}catch(e){}show("signin");$("email").focus();}
$("go").onclick=async()=>{$("go").disabled=true;try{const r=await fetch("/api/auth/sso/grant",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(R)});const j=await r.json().catch(()=>({}));if(!r.ok)return fail(j.error||"Couldn't sign in. Try again.");$("approve").innerHTML="<p>Signed in. You can go back to the app.</p>";back({code:j.code});}catch(e){fail("Couldn't reach Mailflare.");}};
$("cancel").onclick=()=>back({error:"access_denied"});
$("recheck").onclick=(e)=>{e.preventDefault();check();};
// Signed in in another tab (single sign-on or a passkey on Mailflare's page): notice on coming back.
let away=false;
const oidcBtn=$("oidc");if(oidcBtn)oidcBtn.onclick=()=>{away=true;window.open("/api/auth/oidc/start","_blank","noopener");};
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&!$("signin").hidden)check();});
window.addEventListener("focus",()=>{if(away&&!$("signin").hidden)check();});
async function post(path,body){const r=await fetch(path,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return{r,j:await r.json().catch(()=>({}))};}
$("signin").onsubmit=async(e)=>{e.preventDefault();const b=e.submitter||$("signin").querySelector("button");b.disabled=true;
 try{const{r,j}=await post("/api/auth/login",{email:$("email").value.trim(),password:$("password").value});
  if(r.ok&&j.mfaRequired){if(j.methods&&!j.methods.some(m=>m==="totp"||m==="recovery"))return fail("This account uses a passkey. Sign in on Mailflare, then come back here.");challenge=j.challengeToken;show("code");$("otp").focus();return;}
  if(r.ok)return check();fail(j.error||"Wrong email or password.");}catch(e){fail("Couldn't reach Mailflare.");}};
$("code").onsubmit=async(e)=>{e.preventDefault();const b=$("code").querySelector("button");b.disabled=true;
 try{const{r,j}=await post("/api/auth/mfa/verify",{challengeToken:challenge,code:$("otp").value.replace(/\\s/g,"")});if(r.ok)return check();fail(j.error||"That code didn't match.");}catch(e){fail("Couldn't reach Mailflare.");}};
check();
</script>`;
	return page(`Sign in to ${client.name}`, body, script);
}
