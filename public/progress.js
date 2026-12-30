export const activityLabels={waiting:'AI 응답 대기',working:'도구 결과 처리 중',searching:'웹 검색 중',fetching:'웹 자료 확인 중',reading:'프로젝트 자료 읽는 중',editing:'파일 작성·수정 중',command:'명령 실행 중',responding:'답변 생성 중',retrying:'AI 연결 재시도 중'};
const time=value=>Number.isFinite(Date.parse(value))?Date.parse(value):null;
export function newProgress(startedAt=null){return {startedAt:time(startedAt),finishedAt:null,agents:{},git:{},answers:0,connection:'checking',checkedAt:null,terminal:null,finalLabel:null};}
export function progressEvent(p,e){
  const at=time(e.at);
  const agent=()=>p.agents[e.provider||e.speaker]||Object.values(p.agents).find(a=>a.speaker===e.speaker);
  if(e.type==='git'&&['team','room'].includes(e.scope))p.git[e.scope]=e;
  if(e.type==='pending')p.agents[e.provider||e.speaker]={speaker:e.speaker,round:e.round,phase:e.phase,startedAt:at,activity:'waiting',lastActivity:null,active:true};
  if(e.type==='activity'){
    const a=agent();if(a?.active&&activityLabels[e.activity]){a.activity=e.activity;a.lastActivity=at;}
  }
  if(e.type==='answer'||e.type==='error'){
    const a=agent();if(a){a.active=false;a.activity=e.type==='error'?'failed':'done';}if(e.type==='answer')p.answers++;
  }
  if(e.type==='summary'&&e.phase==='chat-final'){p.answers++;const a=agent();if(a)a.active=false;}
  if(e.type==='goal'&&e.final)p.finalLabel=e.status;
  if(e.type==='done'){p.terminal='done';p.finishedAt=at;for(const a of Object.values(p.agents))a.active=false;}
  return p;
}
export function progressJob(p,job,now=Date.now()){
  p.startedAt??=time(job.createdAt);p.checkedAt=now;p.connection='online';p.pausedAt=null;
  if(['done','failed','cancelled','interrupted'].includes(job.status)){p.terminal=job.status;p.finishedAt=time(job.finishedAt)||p.finishedAt||now;for(const a of Object.values(p.agents))a.active=false;}
  return p;
}
export function duration(ms){const seconds=Math.max(0,Math.floor(ms/1000));return seconds<60?`${seconds}초`:`${Math.floor(seconds/60)}분 ${seconds%60}초`;}
export function progressView(p,now=Date.now()){
  const active=Object.values(p.agents).filter(a=>a.active),stale=p.connection!=='online'||!p.checkedAt||now-p.checkedAt>(p.staleAfterMs||15000);
  const state=p.terminal?'finished':stale?'unknown':'running';
  const title=p.terminal?({done:'작업 종료',failed:'작업 실패',cancelled:'사용자 중단',interrupted:'워커 재시작으로 중단',not_submitted:'전송 실패 · 맥에 접수되지 않음'}[p.terminal]||'실행 상태 확인 필요'):p.pausedAt?'연결 끊김 · 자동 조회 중지':stale?'연결 확인 중 · 실행 여부 미확인':active.length?`${active.map(a=>a.speaker).join(' · ')} 작업 중`:'맥에서 다음 단계 진행 중';
  return {state,title,elapsed:p.startedAt?`전체 경과 ${duration((p.finishedAt||p.pausedAt||now)-p.startedAt)}`:'전체 시작 시각 미기록',connection:p.checkedAt?`마지막 연결 확인 ${duration(now-p.checkedAt)} 전`:'맥 연결 확인 대기',answers:`답변 ${p.answers}개 수신`,agents:active.map(a=>({
    speaker:a.speaker,detail:`${a.round?`${a.round}번째 차례 · `:''}${a.phase==='team-plan'?'독립 접근법 · ':''}${activityLabels[a.activity]}${a.startedAt?` · ${duration(now-a.startedAt)} 경과`:''}`,
    note:stale?'웹 연결이 끊겨 현재 AI 활동을 확인할 수 없습니다.':a.lastActivity?`마지막 AI 활동 ${duration(now-a.lastActivity)} 전${now-a.lastActivity>90000?' · 새 활동 보고를 기다리고 있습니다.':''}`:'세부 활동 보고 대기 · 응답 생성과 도구 작업을 아직 구분할 수 없습니다.'
  }))};
}
export function replayHistory(saved,history=[],mode,workflow){
  const prompt=history.at(-1),index=prompt?saved.findLastIndex(m=>m.speaker==='사용자'&&m.text===prompt.text):-1;
  return index>=0?saved.slice(0,index+1):history.map(m=>({...m,mode,workflow}));
}
export function jobFailureMessage(job){
  return job.error==='terminated'?'맥의 응답 연결이 끊겨 작업이 중단됐습니다. 저장된 답변과 파일은 남아 있습니다. 같은 팀으로 이어서 진행할 수 있습니다.':job.error||'작업이 완료되지 않았습니다.';
}

// Never replay POST after a lost acknowledgement: confirm the same ID with one GET.
export async function submitJobOnce(json,id,type,request){
  try{return await json('/api/jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,type,request})});}
  catch(error){
    if(error.status>=400&&error.status<500){error.submissionState='rejected';throw error;}
    try{return await json(`/api/jobs/${id}?after=0`);}
    catch(check){
      if(check.status===404)throw Object.assign(new Error('질문이 맥에 접수되지 않았습니다. 입력 내용을 복원했으니 다시 보내세요.'),{status:404,submissionState:'not_submitted'});
      throw Object.assign(new Error('전송 결과를 확인하지 못해 자동 조회를 멈췄습니다. 중복 실행을 막기 위해 다시 보내지 않았습니다. 이전 작업 다시 조회를 눌러 접수 여부를 확인하세요.'),{submissionState:'unknown'});
    }
  }
}

export function boundedHistory(items,current,{maxChars=24000,maxMessages=100}={}){
  const history=[...items.map(({speaker,text})=>({speaker,text})),{speaker:'사용자',text:current}];
  if(history.length<=maxMessages&&history.reduce((n,m)=>n+m.text.length,0)<=maxChars)return {history,windowed:false};
  if(current.length>maxChars)throw new Error('새 질문이 너무 깁니다. 질문을 나누어 보내세요.');
  const first=items.find(m=>m.speaker==='사용자'),anchor=first?{speaker:'사용자',text:first.text.slice(0,4000)+(first.text.length>4000?'\n[처음 요청 일부 생략]':'')}:null;
  let remaining=maxChars-current.length-(anchor?.text.length||0);const recent=[];
  for(let i=items.length-1;i>=0&&recent.length<maxMessages-2;i--){const m=items[i];if(m===first)break;if(m.text.length<=remaining){recent.unshift({speaker:m.speaker,text:m.text});remaining-=m.text.length;}else{const mark='\n[이전 발언 일부 생략]';if(remaining>mark.length+200)recent.unshift({speaker:m.speaker,text:m.text.slice(0,remaining-mark.length)+mark});break;}}
  return {history:[...(anchor?[anchor]:[]),...recent,{speaker:'사용자',text:current}],windowed:true};
}
