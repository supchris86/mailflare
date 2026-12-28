// Settings from the environment (.env written by setup.sh, plus compose.yml).
const need = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(name + " is not set");
  return v;
};

export const config = {
  port: Number(process.env.PORT || 8090),
  serverName: process.env.SERVER_NAME || "messages.internal",
  hsUrl: (process.env.HS_URL || "http://continuwuity:6167").replace(/\/+$/, ""),
  bridgeUrl: (process.env.BRIDGE_URL || "http://gmessages:29336").replace(/\/+$/, ""),
  dataDir: process.env.DATA_DIR || "/data",
  bridgeDir: process.env.BRIDGE_DIR || "/bridge",
  get asToken() { return need("AS_TOKEN"); },
  get dpHsToken() { return need("DP_HS_TOKEN"); },
  get provisionSecret() { return need("PROVISION_SECRET"); },
  get messagesSecret() { return need("MESSAGES_SECRET"); },
  get registrationToken() { return need("REGISTRATION_TOKEN"); },
  // Continuwuity 0.5.5+ takes only its own one-time token (printed to its log) until the first account exists.
  // ./first-run.sh copies it here.
  get firstRunToken() { return process.env.FIRST_RUN_TOKEN || ""; },
};
