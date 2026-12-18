import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createClaudeLogin,claudeLoginUrl} from '../claude-login.mjs';
import {createServer} from '../server.mjs';
import {callLocalAgent} from '../local-agents.mjs';
const url='https://claude.com/cai/oauth/authorize?response_type=code&state=test-state&code_challenge=test-challenge&redirect_uri='+encodeURIComponent('https://platform.claude.com/oauth/code/callback');
test('실제 로그인 오류 문구는 재연결 안내로 분류하되 한도·기타 실패를 로그인 만료로 단정하지 않음',async()=>{
  const run=stderr=>callLocalAgent('claude',{system:'test',user:'test'},{runner:async()=>({code:1,stdout:'',stderr})});
  await assert.rejects(run('Login expired. private raw data'),e=>e.code==='AI_AUTH_REQUIRED'&&/Claude 연결 관리/.test(e.message)&&!e.message.includes('private raw'));
  await assert.rejects(run('Rate limit exceeded'),e=>e.code!=='AI_AUTH_REQUIRED');
});
function fixture(){
  let ready=false,time=100000;const children=[],timers=[],commands=[];
  const manager=createClaudeLogin({env:{HOME:'/test',PATH:'/bin',ANTHROPIC_API_KEY:'must-not-reach-child'},now:()=>time,
    status:async()=>[{id:'claude',ready,installed:true,status:ready?'구독 로그인 확인':'로그인 필요'}],executable:async()=>'/test/claude',
    setTimer:(fn,ms)=>{const t={fn,ms,unref(){}};timers.push(t);return t;},clearTimer:t=>{if(t)t.cleared=true;},
    spawnImpl:(command,args,options)=>{commands.push({command,args,options});const c=new EventEmitter();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdin=new PassThrough();c.signals=[];c.kill=s=>{c.signals.push(s);return true;};children.push(c);return c;}});
  return {manager,children,timers,commands,setReady:value=>{ready=value;},advance:ms=>{time+=ms;}};
}
test('Claude 로그인 URL은 공식 PKCE 코드 흐름과 고정 콜백만 허용함',()=>{
  assert.equal(claudeLoginUrl('\x1b]8;;'+url+'\x07'+url+'\x1b]8;;\x07'),url);
  for(const bad of [url.replace('claude.com','evil.example'),url.replace('claude.com','claude.com.evil.example'),url.replace('https:','http:'),url.replace('code_challenge','other'),url.replace(encodeURIComponent('https://platform.claude.com/oauth/code/callback'),encodeURIComponent('https://evil.example/callback'))])assert.equal(claudeLoginUrl(bad),null);
});
test('구독 로그인만 실행하고 URL과 일회용 코드를 메모리로 중계한 뒤 실제 로그인 상태를 확인함',async()=>{
  const f=fixture();const [one,two]=await Promise.all([f.manager.start(),f.manager.start()]);assert.equal(one.attempt.id,two.attempt.id);assert.equal(f.children.length,1);
  const command=f.commands[0];assert.deepEqual(command.args,['auth','login','--claudeai']);assert.equal(command.options.env.ANTHROPIC_API_KEY,undefined);assert.equal(command.options.shell,false);
  const c=f.children[0];c.stdout.write(url.slice(0,90));c.stdout.write(url.slice(90)+'\n');c.stderr.write('secret diagnostic text must stay private');
  const waiting=await f.manager.view();assert.equal(waiting.attempt.status,'waiting');assert.equal(waiting.attempt.loginUrl,url);assert.ok(!JSON.stringify(waiting).includes('secret diagnostic'));
  let input='';c.stdin.on('data',chunk=>{input+=chunk;});f.manager.code({id:one.attempt.id,code:'one-time-code#state'});assert.equal(input,'one-time-code#state\n');
  assert.throws(()=>f.manager.code({id:one.attempt.id,code:'duplicate'}),e=>e.status===409);
  f.setReady(true);c.emit('close',0);await new Promise(r=>setImmediate(r));const done=await f.manager.view();assert.equal(done.ready,true);assert.equal(done.attempt.loginUrl,null);assert.ok(!JSON.stringify(done).includes('one-time-code'));f.manager.close();
});
test('기존 정상 로그인을 불필요하게 다시 시작하거나 유료 인증 경로로 바꾸지 않음',async()=>{
  const f=fixture();f.setReady(true);assert.equal((await f.manager.start()).ready,true);assert.equal(f.children.length,0);f.manager.close();
});
test('만료·취소·오래된 시도·줄바꿈 코드·재시작 연타를 제한하고 자식 프로세스를 정리함',async()=>{
  const f=fixture(),a=await f.manager.start();f.children[0].stdout.write(url+'\n');
  assert.throws(()=>f.manager.code({id:'wrong',code:'valid-code'}),e=>e.status===409);
  for(const code of ['bad\ncode','short','x'.repeat(2049)])assert.throws(()=>f.manager.code({id:a.attempt.id,code}),e=>e.status===400);
  f.manager.cancel({id:a.attempt.id});assert.deepEqual(f.children[0].signals,['SIGTERM']);assert.equal((await f.manager.view()).attempt.loginUrl,null);
  await assert.rejects(f.manager.start(),e=>e.status===429);f.advance(30001);const b=await f.manager.start();f.children[1].stdout.write(url+'\n');f.advance(300001);
  assert.throws(()=>f.manager.code({id:b.attempt.id,code:'valid-code'}),e=>e.status===410);assert.equal((await f.manager.view()).attempt.status,'expired');f.manager.close();
});
test('CLI 실패는 원문 비밀정보 없이 보고하고 서비스 종료 뒤 새 로그인을 시작하지 않음',async()=>{
  const f=fixture();await f.manager.start();f.children[0].stderr.write('private raw diagnostics');f.children[0].emit('close',1);await new Promise(r=>setImmediate(r));
  const state=await f.manager.view();assert.equal(state.attempt.status,'failed');assert.ok(!JSON.stringify(state).includes('private raw'));f.manager.close();await assert.rejects(f.manager.start(),e=>e.status===503);
});
test('로컬 재연결 API는 출처·실행 중 작업을 보호하고 회의 기록에 인증 코드를 넣지 않음',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'ideas-auth-ui-')),f=fixture();const server=createServer({env:{},projectRoot:root,loginController:f.manager,status:async()=>[]});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=(route,body={},origin=base)=>fetch(base+route,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('/api/claude-login/start',{},'https://evil.example')).status,403);assert.equal(f.children.length,0);
  const a=await (await post('/api/claude-login/start')).json();assert.equal(f.children.length,1);
  const blocked=await post('/api/meeting',{mode:'demo',participants:['gpt'],review:false,history:[{speaker:'사용자',text:'테스트'}]});assert.equal(blocked.status,400);assert.match((await blocked.json()).error,/로그인 연결/);
  assert.deepEqual((await (await fetch(base+'/api/session')).json()).messages,[]);
  assert.equal((await post('/api/claude-login/cancel',{id:a.attempt.id})).status,200);
});
