import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { expect, it } from 'vitest';
import { EncryptedGoogleTokenStore } from '../auth/encrypted-google-token-store.js';

it('boots disconnected, rejects foreign forms, and reloads encrypted credentials after restart',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'deadline-app-'));
  const key=randomBytes(32);
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=(probe.address() as {port:number}).port;await new Promise<void>(resolve=>probe.close(()=>resolve()));
  let child: ChildProcess | undefined;
  async function stop(){if(child && child.exitCode===null){const ended=once(child,'exit');child.kill();await ended;}}
  async function boot(){
    child=spawn(process.execPath,['--import','tsx','src/gmail-reader.ts'],{cwd:process.cwd(),env:{...process.env,
      GOOGLE_CLIENT_ID:'synthetic-client',GOOGLE_CLIENT_SECRET:'synthetic-secret',
      GOOGLE_REDIRECT_URI:`http://localhost:${port}/oauth2/callback`,GMAIL_PORT:String(port),
      TOKEN_ENCRYPTION_KEY:key.toString('base64'),GOOGLE_TOKEN_PATH:join(directory,'token.json'),
      SQLITE_PATH:join(directory,'db.sqlite'),ENABLE_REAL_EMAIL_EXTRACTION:'false'},stdio:['ignore','pipe','pipe']});
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('App startup timed out')),10000);
      child!.stdout!.on('data',data=>{if(String(data).includes('DeadlineDealer:')){clearTimeout(timer);resolve();}});
      child!.once('exit',()=>{clearTimeout(timer);reject(new Error('App exited during startup'));});
    });
  }
  try {
    await boot();const base=`http://127.0.0.1:${port}`;
    expect(await (await fetch(base+'/health')).json()).toMatchObject({connected:false,enabled:false});
    const page=await (await fetch(base)).text();expect(page).toContain('Connect Google');
    expect((await fetch(base+'/sync',{method:'POST'})).status).toBe(403);
    expect((await fetch(base+'/oauth2/callback?state=fake&code=fake')).status).toBe(400);
    await stop();
    await new EncryptedGoogleTokenStore(join(directory,'token.json'),key).save({refresh_token:'synthetic-refresh'});
    await boot();
    expect(await (await fetch(base+'/health')).json()).toMatchObject({connected:true,enabled:false});
    expect(await (await fetch(base)).text()).toContain('Sync inbox');
  } finally {await stop();await rm(directory,{recursive:true,force:true});}
},30000);
