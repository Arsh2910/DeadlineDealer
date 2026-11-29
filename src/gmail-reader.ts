import 'dotenv/config';
import { randomBytes, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import express from 'express';
import { google } from 'googleapis';
import { z } from 'zod';
import { EncryptedGoogleTokenStore } from './auth/encrypted-google-token-store.js';
import type { GoogleToken } from './auth/google-token.schema.js';
import { mergeGoogleToken } from './auth/merge-google-token.js';
import { parseTokenEncryptionKey } from './auth/token-encryption-key.js';
import { LocalStore } from './local/store.js';
import { InboxWorker } from './local/worker.js';
import { dashboard } from './local/dashboard.js';

const config = z.object({
  GMAIL_PORT:z.coerce.number().int().min(1024).max(65535).default(3001),
  GMAIL_MAX_RESULTS:z.coerce.number().int().min(1).max(50).default(1),
  POLL_INTERVAL_SECONDS:z.coerce.number().int().min(30).max(86400).default(60),
  GOOGLE_CLIENT_ID:z.string().min(1), GOOGLE_CLIENT_SECRET:z.string().min(1),
  GOOGLE_REDIRECT_URI:z.url(), USER_TIMEZONE:z.string().default('Asia/Kolkata'),
}).parse(process.env);
const app = express();
app.use(express.urlencoded({extended:false,limit:'8kb'}));
const csrf = randomBytes(32).toString('hex');
// This personal app is loopback-only. Reject foreign hosts and cross-site forms.
app.use((req,res,next)=>{
  const hosts = [`localhost:${config.GMAIL_PORT}`,`127.0.0.1:${config.GMAIL_PORT}`];
  if (!hosts.includes(req.get('host') ?? '')) { res.sendStatus(403); return; }
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  if (req.method==='POST' && req.body?.csrf!==csrf) {res.sendStatus(403); return;}
  next();
});
const oauth = new google.auth.OAuth2(config.GOOGLE_CLIENT_ID,config.GOOGLE_CLIENT_SECRET,config.GOOGLE_REDIRECT_URI);
const tokenStore = new EncryptedGoogleTokenStore(resolve(process.env.GOOGLE_TOKEN_PATH ?? '.deadline-dealer/google-token.enc.json'),parseTokenEncryptionKey(process.env.TOKEN_ENCRYPTION_KEY));
const store = new LocalStore(resolve(process.env.SQLITE_PATH ?? '.deadline-dealer/deadlines.sqlite'));
const worker = new InboxWorker(store,google.gmail({version:'v1',auth:oauth}),google.calendar({version:'v3',auth:oauth}),config.USER_TIMEZONE);
let token: GoogleToken | null = null;
let connecting = false;
let state: {value:string;expires:number} | null = null;
let tokenWrites = Promise.resolve();
// Serialize refresh writes; refresh responses often omit refresh_token.
function persist(credentials: Parameters<typeof oauth.setCredentials>[0]) {
  const task = tokenWrites.then(async()=>{
    const merged = mergeGoogleToken(credentials,token);
    await tokenStore.save(merged);
    token = merged;
  });
  tokenWrites = task.catch(()=>{console.error('Could not save refreshed credentials. Check local token storage.');});
  return task;
}
const enabled = process.env.ENABLE_REAL_EMAIL_EXTRACTION === 'true';
function sync() {
  if (!token || !enabled) return;
  void worker.poll().catch(()=>{console.error('Local worker failed; check the dashboard.');});
}
app.get('/',(_req,res)=>res.send(dashboard(store.list(),csrf,Boolean(token),worker.busy,
  !enabled?'Email processing disabled in configuration':worker.lastError ?? (worker.lastRun?`Last poll ${worker.lastRun}`:'Waiting for first poll'))));
app.get('/health',(_req,res)=>res.json({connected:Boolean(token),busy:worker.busy,enabled,lastRun:worker.lastRun,error:worker.lastError}));
app.get('/auth/google',(_req,res)=>{
  if (token) {res.status(409).send('Disconnect the current Google account first.');return;}
  state={value:randomBytes(32).toString('hex'),expires:Date.now()+600000};
  res.cookie('oauth_state',state.value,{httpOnly:true,sameSite:'lax',maxAge:600000});
  res.redirect(oauth.generateAuthUrl({access_type:'offline',prompt:'consent',scope:['openid','email','profile','https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/calendar.app.created'],state:state.value}));
});
app.get('/oauth2/callback',async(req,res)=>{
  const cookie=req.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith('oauth_state='))?.slice(12);
  if (!state || state.expires<Date.now() || req.query.state!==state.value || cookie!==state.value || typeof req.query.code!=='string') {res.status(400).send('Invalid or expired Google connection. Start again.');return;}
  state=null;res.clearCookie('oauth_state');
  connecting=true;
  try {
    const {tokens}=await oauth.getToken(req.query.code);
    oauth.setCredentials(tokens);
    const profile=await google.gmail({version:'v1',auth:oauth}).users.getProfile({userId:'me'});
    if (!profile.data.emailAddress) throw new Error('Missing account identity');
    const account=createHash('sha256').update(profile.data.emailAddress.toLowerCase()).digest('hex');
    const previous=store.setting('googleAccount');
    if(previous && previous!==account) {
      oauth.setCredentials({});
      res.status(409).send('This local workspace belongs to another Google account. Use a separate SQLITE_PATH, GOOGLE_TOKEN_PATH and CALENDAR_STATE_PATH for another account.');return;
    }
    await persist(tokens);oauth.setCredentials(token!);
    store.setSetting('googleAccount',account);
    res.redirect('/');sync();
  } catch {oauth.setCredentials({});res.status(500).send('Google connection failed. Check consent and try again.');}
  finally {connecting=false;}
});
app.post('/sync',(_req,res)=>{sync();res.redirect('/');});
const reviewSchema=z.object({choice:z.enum(['approve','reject','retry']),due:z.string().max(80).optional(),targetId:z.string().max(200).optional()});
app.post('/review/:id',async(req,res)=>{
  if (!token) {res.status(401).send('Connect Google first.');return;}
  try {await worker.review(String(req.params.id),reviewSchema.parse(req.body));res.redirect('/');}
  catch {res.status(400).send('Could not apply this decision. Refresh the dashboard, check the future ISO date/time and selected deadline, then try again.');}
});
app.post('/disconnect',async(_req,res)=>{
  try {
    await worker.exclusive(async()=>{
      // Clear locally even if remote revocation is unavailable.
      try {if(token) await oauth.revokeToken(token.refresh_token);} catch {console.warn('Remote revocation unavailable; revoke access in Google Account settings.');}
      await tokenWrites;await tokenStore.clear();token=null;oauth.setCredentials({});
    });res.redirect('/');
  } catch {res.status(409).send('Wait for processing to finish before disconnecting.');}
});
app.post('/clear',async(_req,res)=>{
  try {await worker.exclusive(async()=>store.clear());res.redirect('/');}
  catch {res.status(409).send('Wait for processing to finish before clearing history.');}
});
async function start() {
  token=await tokenStore.load();
  if(token){oauth.setCredentials(token);console.log('Loaded encrypted Google credentials');}
  oauth.on('tokens',credentials=>{
    if(token && !connecting) void persist(credentials).catch(()=>{});
  });
  app.listen(config.GMAIL_PORT,'127.0.0.1',()=>{
    console.log(`DeadlineDealer: http://localhost:${config.GMAIL_PORT}`);
    sync();
  });
  setInterval(sync,config.POLL_INTERVAL_SECONDS*1000).unref();
}
void start().catch(()=>{console.error('Startup failed. Check encryption key and local token file; do not replace the key for an existing file.');process.exitCode=1;});
