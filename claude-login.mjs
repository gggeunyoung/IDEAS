import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {executableFor,localStatus,subscriptionEnv} from './local-agents.mjs';

const pending=new Set(['starting','waiting','verifying']);
const fail=(status,message)=>Object.assign(new Error(message),{status});
export function claudeLoginUrl(text){
  for(const match of text.matchAll(/https:\/\/[^\s\x00-\x20\x7f]+/g)){
    try{const url=new URL(match[0]);
      if(!['claude.com','claude.ai'].includes(url.hostname)||url.port||url.username||url.password||!['/cai/oauth/authorize','/oauth/authorize'].includes(url.pathname))continue;
      if(url.searchParams.get('response_type')!=='code'||!url.searchParams.get('state')||!url.searchParams.get('code_challenge')||url.searchParams.get('redirect_uri')!=='https://platform.claude.com/oauth/code/callback')continue;
      return url.href;
    }catch{}
  }return null;
}
export function createClaudeLogin({env=process.env,spawnImpl=spawn,status=localStatus,executable=executableFor,now=Date.now,timeoutMs=300000,setTimer=setTimeout,clearTimer=clearTimeout}={}){
  let attempt=null,starting=null,nextStart=0,closed=false;
  const snapshot=()=>attempt?{id:attempt.id,status:attempt.status,expiresAt:new Date(attempt.expiresAt).toISOString(),loginUrl:pending.has(attempt.status)?attempt.url:null,message:attempt.message}:null;
  const stop=a=>{clearTimer(a.timer);if(a.child&&!a.exited){a.child.kill('SIGTERM');const kill=setTimer(()=>{if(!a.exited)a.child.kill('SIGKILL');},1500);kill.unref?.();}};
  const finish=(a,state,message)=>{if(attempt!==a||!pending.has(a.status))return;a.status=state;a.message=message;a.url=null;stop(a);};
  const health=async()=>{const p=(await status({env})).find(p=>p.id==='claude');return {ready:p?.ready===true,installed:p?.installed===true,loginExpiresAt:p?.loginExpiresAt||null,message:p?.status||'Claude 상태를 확인하지 못했습니다.'};};
  async function view(){
    if(attempt&&pending.has(attempt.status)&&now()>=attempt.expiresAt)finish(attempt,'expired','로그인 대기 시간이 지났습니다. 다시 시작하세요.');
    const auth=await health();if(auth.ready&&attempt&&pending.has(attempt.status))finish(attempt,'ready','Claude 구독 로그인 확인');
    return {...auth,attempt:snapshot()};
  }
  async function start(){
    if(closed)throw fail(503,'로그인 서비스를 다시 연결하세요.');
    if(starting)return starting;
    starting=(async()=>{
      const current=await view();if(closed)throw fail(503,'로그인 서비스를 다시 연결하세요.');if(current.ready||attempt&&pending.has(attempt.status))return current;
      if(!current.installed)throw fail(409,'맥에 Claude CLI를 먼저 설치해야 합니다.');
      if(now()<nextStart)throw fail(429,'로그인 재시작은 30초 뒤 다시 시도하세요.');nextStart=now()+30000;
      const a={id:randomUUID(),status:'starting',expiresAt:now()+timeoutMs,url:null,message:'Claude 공식 로그인 페이지를 준비하고 있습니다.',child:null,exited:false};attempt=a;
      a.timer=setTimer(()=>finish(a,'expired','로그인 대기 시간이 지났습니다. 다시 시작하세요.'),timeoutMs);a.timer.unref?.();
      try{
        a.child=spawnImpl(await executable('claude',env),['auth','login','--claudeai'],{cwd:tmpdir(),env:subscriptionEnv(env),stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true});
        let buffer='';const output=chunk=>{if(attempt!==a||!pending.has(a.status))return;buffer=(buffer+chunk.toString()).slice(-32768);const url=claudeLoginUrl(buffer);if(url){a.url=url;if(a.status==='starting'){a.status='waiting';a.message='Claude 공식 페이지에서 승인하고, 코드가 표시되면 아래에 입력하세요.';}}};
        a.child.stdout.on('data',output);a.child.stderr.on('data',output);a.child.stdin.on('error',()=>{});
        a.child.on('error',()=>finish(a,'failed','Claude 로그인 프로그램을 실행하지 못했습니다. 맥의 CLI 설치를 확인하세요.'));
        a.child.on('close',async code=>{a.exited=true;if(attempt!==a||!pending.has(a.status))return;
          try{const auth=code===0?await health():null;finish(a,auth?.ready?'ready':'failed',auth?.ready?'Claude 구독 로그인 확인':'로그인을 완료하지 못했습니다. 공식 페이지 승인과 코드를 확인한 뒤 다시 시작하세요.');}catch{finish(a,'failed','로그인 후 상태를 확인하지 못했습니다. 연결 다시 확인을 눌러 주세요.');}
        });
      }catch{finish(a,'failed','Claude 로그인 프로그램을 실행하지 못했습니다.');}
      return {...current,attempt:snapshot()};
    })();try{return await starting;}finally{starting=null;}
  }
  function code({id,code}){
    const a=attempt;if(!a||a.id!==id)throw fail(409,'현재 로그인 시도가 아닙니다. 연결 상태를 다시 확인하세요.');
    if(now()>=a.expiresAt){finish(a,'expired','로그인 코드가 만료됐습니다. 다시 시작하세요.');throw fail(410,'로그인 코드가 만료됐습니다. 다시 시작하세요.');}
    if(a.status!=='waiting')throw fail(409,'코드를 입력할 수 있는 로그인 대기 상태가 아닙니다.');
    if(typeof code!=='string'||code.length<6||code.length>2048||!/^[A-Za-z0-9._~+/#=-]+$/.test(code))throw fail(400,'Claude 공식 페이지에 표시된 로그인 코드만 입력하세요.');
    a.status='verifying';a.message='맥에서 로그인 승인을 확인하고 있습니다.';a.child.stdin.write(code+'\n');return {attempt:snapshot()};
  }
  function cancel({id}){if(!attempt||attempt.id!==id)throw fail(409,'현재 로그인 시도가 아닙니다.');finish(attempt,'cancelled','로그인 연결을 취소했습니다.');return {attempt:snapshot()};}
  return {view,start,code,cancel,active:()=>!!starting||!!attempt&&pending.has(attempt.status),close(){closed=true;if(attempt)finish(attempt,'cancelled','맥 서비스가 종료되어 로그인 연결을 닫았습니다.');}};
}
