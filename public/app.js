import {pollDelay,hasJobUpdate,waitForPoll} from './polling.js';
import {newProgress,progressEvent,progressJob,progressView,replayHistory,jobFailureMessage,submitJobOnce,boundedHistory} from './progress.js';
const $=id=>document.getElementById(id);
// Shown by default in index.html; only a page actually served by the room server reaches this line.
$('boot-warning')?.remove();
let messages=[],config,running=false,controller,currentRoom='platform',rooms=[],remoteJob=null;
const apiUrl=route=>route+(route.includes('?')?'&':'?')+'roomId='+encodeURIComponent(currentRoom);
const api=async(route,options)=>{const response=await fetch(apiUrl(route),options);if(response.status===401&&!localServer)showLogin();return response;};
try{const saved=JSON.parse(localStorage.getItem('ideas-room')||'[]');if(Array.isArray(saved))messages=saved.filter(m=>m&&typeof m.text==='string'&&typeof m.speaker==='string');}catch{}
function artifactLink(artifact){
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(artifact?.id||''))return;
  $('artifact').href=apiUrl(`/api/artifacts/${artifact.id}`);$('artifact').download=`ideas-${artifact.id}.md`;$('artifact').hidden=false;
}
try{artifactLink(JSON.parse(localStorage.getItem('ideas-artifact')||'null'));}catch{}
let preferences={};
try{preferences=JSON.parse(localStorage.getItem('ideas-settings')||'{}')||{};}catch{}
for(const [id,key,values] of [['mode','mode',['subscription','live','demo']],['workflow','workflow',['discuss','draft','files','goal','team']]])if(values.includes(preferences[key]))$(id).value=preferences[key];
if(['pc','project'].includes(preferences.execution))$('team-execution').value=preferences.execution;
if(['research','build'].includes(preferences.teamFocus))$('team-focus').value=preferences.teamFocus;
if(typeof preferences.review==='boolean')$('review').checked=preferences.review;
if(typeof preferences.webSearch==='boolean')$('web-search').checked=preferences.webSearch;
function savePreferences(){preferences={workflowVersion:2,execution:$('team-execution').value,teamFocus:$('team-focus').value,mode:$('mode').value,workflow:$('workflow').value,writer:$('writer').value,review:$('review').checked,webSearch:$('web-search').checked};try{localStorage.setItem('ideas-settings',JSON.stringify(preferences));}catch{}}

const goalLabels={complete:'완료',field_pending:'현장 검증 대기',blocked:'해결 장애',budget_exhausted:'실행 예산 도달',stalled:'진전 없이 반복',cancelled:'사용자 중단',failed:'실행 실패',goal_running:'목표 실행 중',need_user:'사용자 결정 필요'};
const phases={'chat-proposal':'독립 제안 · 토론','chat-review':'상호 검토 · 토론','chat-final':'최종 답변 · GPT 작성',summary:'회의 정리','team-plan':'독립 접근법',team:'팀 작업',implement:'실제 구현',execute:'실제 작업 상태',plan:'작업 계획',draft:'파일 초안',review:'다른 AI 검토',final:'검토 반영 수정본'};
const stage=m=>phases[m.phase]|| (m.round===3?'초안 검토':m.round===2?(m.workflow==='draft'?'작성자 초안':'상호 검토'):'독립 제안');
function save(){try{localStorage.setItem('ideas-room:'+currentRoom,JSON.stringify(messages));}catch{$('status').textContent='브라우저 저장에 실패했습니다. 회의록을 내보내세요.';}}
function inlineText(root,text){
  const parts=text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>]+)/g);
  for(const part of parts){
    if(part.startsWith('**')&&part.endsWith('**')){const strong=document.createElement('strong');strong.textContent=part.slice(2,-2);root.append(strong);}
    else if(part.startsWith('`')&&part.endsWith('`')){const code=document.createElement('code');code.textContent=part.slice(1,-1);root.append(code);}
    else{const match=/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part),href=match?.[2]||(/^https?:\/\//.test(part)?part:null);let linked=false;
      if(href){try{const url=new URL(href);if(['https:','http:'].includes(url.protocol)&&!url.username&&!url.password){const a=document.createElement('a');a.href=url.href;a.textContent=match?.[1]||part;a.target='_blank';a.rel='noopener noreferrer';root.append(a);linked=true;}}catch{}}
      if(!linked)root.append(document.createTextNode(part));
    }
  }
}
function renderText(root,text){
  const lines=text.split('\n');let paragraph=[],lists=[];
  const flush=()=>{if(paragraph.length){const p=document.createElement('p');inlineText(p,paragraph.join(' '));root.append(p);paragraph=[];}};
  const cells=line=>line.trim().replace(/^\||\|$/g,'').split('|').map(s=>s.trim());
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(/^\s*```/.test(line)){flush();lists=[];const pre=document.createElement('pre'),code=document.createElement('code');const content=[];while(++i<lines.length&&!/^\s*```/.test(lines[i]))content.push(lines[i]);code.textContent=content.join('\n');pre.append(code);root.append(pre);continue;}
    if(!line.trim()){flush();continue;}
    if(line.includes('|')&&lines[i+1]&&cells(lines[i+1]).every(c=>/^:?-{3,}:?$/.test(c))){flush();lists=[];const wrap=document.createElement('div');wrap.className='table-wrap';const table=document.createElement('table'),head=document.createElement('thead'),row=document.createElement('tr'),titles=cells(line).slice(0,20);for(const title of titles){const th=document.createElement('th');inlineText(th,title);row.append(th);}head.append(row);table.append(head);i++;const body=document.createElement('tbody');while(lines[i+1]?.includes('|')){const row=document.createElement('tr'),values=cells(lines[++i]);for(let n=0;n<titles.length;n++){const td=document.createElement('td');inlineText(td,values[n]||'');row.append(td);}body.append(row);}table.append(body);wrap.append(table);root.append(wrap);continue;}
    const heading=/^\s*(#{1,6})\s+(.+)$/.exec(line);
    if(heading){flush();lists=[];const h=document.createElement('h'+Math.min(4,heading[1].length+1));inlineText(h,heading[2]);root.append(h);continue;}
    const item=/^(\s*)(?:\\)?([-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if(item){flush();const indent=item[1].replace(/\t/g,'  ').length,tag=/^\d/.test(item[2])?'ol':'ul';while(lists.length&&lists.at(-1).indent>indent)lists.pop();if(!lists.length||lists.at(-1).indent<indent||lists.at(-1).tag!==tag){const list=document.createElement(tag);if(tag==='ol')list.start=parseInt(item[2],10);const parent=lists.at(-1)?.item||root;parent.append(list);lists.push({indent,tag,list,item:null});}const li=document.createElement('li');inlineText(li,item[3]);lists.at(-1).list.append(li);lists.at(-1).item=li;continue;}
    lists=[];
    if(/^\s*>/.test(line)){flush();const quote=document.createElement('blockquote');inlineText(quote,line.replace(/^\s*>\s?/,''));root.append(quote);continue;}
    if(/^\s*[-*_]{3,}\s*$/.test(line)){flush();root.append(document.createElement('hr'));continue;}
    paragraph.push(line.trim());
  }
  flush();
}
let renderedMessages=[],renderedRoom=null,unreadReplies=0;
function messageCard(m){
  if(m.type==='goal'){
    const note=document.createElement('details');note.className='bubble run-note';note.open=['need_user','failed'].includes(m.status);const summary=document.createElement('summary');summary.textContent=m.text.split('\n')[0];const body=document.createElement('div');body.className='body';renderText(body,m.text);note.append(summary,body);return note;
  }
  const card=document.createElement('article');card.className='bubble'+(m.speaker==='사용자'?' user':'')+(m.error?' error':'')+(m.type==='summary'?' meeting-summary':'');if(m.type==='summary')card.setAttribute('aria-label',m.phase==='chat-final'?'사용자 요청에 대한 최종 답변':'회의 정리');card.dataset.speaker=m.speaker;
  const meta=document.createElement('div');meta.className='meta';const avatar=document.createElement('span');avatar.className='avatar';avatar.setAttribute('aria-hidden','true');avatar.textContent={GPT:'G',Claude:'C',Gemini:'Gm','사용자':'나','실행기':'정'}[m.speaker]||'AI';const speaker=document.createElement('strong');speaker.textContent=m.speaker;meta.append(avatar,speaker);
  const label=document.createElement('span');label.textContent=m.speaker==='사용자'?'나의 의견':`${m.mode==='demo'?'데모 · ':''}${m.phase==='team'&&m.round?`${m.round}번째 차례` :stage(m)}${m.error?' · 실패':''}`;meta.append(label);
  const copy=document.createElement('button');copy.className='copy-answer';copy.textContent='복사';copy.setAttribute('aria-label',m.speaker+' 발언 복사');copy.onclick=async()=>{try{await navigator.clipboard.writeText(m.text);copy.textContent='복사됨';}catch{copy.textContent='복사 실패';}setTimeout(()=>copy.textContent='복사',2000);};meta.append(copy);card.append(meta);
  const cut=m.phase==='team'?['\n\n이번 차례의 새 근거·판단:','\n\n변경 파일:','\n\n파일 변경 없음'].map(mark=>m.text.indexOf(mark)).filter(index=>index>=0).sort((a,b)=>a-b)[0]:undefined;
  const body=document.createElement('div');body.className='body';renderText(body,cut==null?m.text:m.text.slice(0,cut));if(m.discussion){const discussion=document.createElement('details');discussion.className='discussion-content';const title=document.createElement('summary');title.textContent='토론 내용 보기';discussion.append(title,body);card.append(discussion);}else card.append(body);
  if(m.phase==='chat-final'){const by=document.createElement('p');by.className='usage';by.textContent=m.mode==='demo'?'데모 표시입니다. 실제 GPT 답변이 아닙니다.':'GPT가 토론 결과와 사용자 요청을 반영해 작성했습니다.';card.append(by);}
  if(m.requirements?.length){const d=document.createElement('details');d.className='message-details';const title=document.createElement('summary');title.textContent='파악한 요청';const text=document.createElement('p');text.textContent=m.requirements.join(' · ');d.append(title,text);card.append(d);}
  for(const f of m.attachments||[]){if(!/^\/api\/deliverables\/[0-9a-f-]{36}\/final\/file\?path=/.test(f.url||''))continue;const a=document.createElement('a');a.className='result-link';a.href=apiUrl(f.url);a.textContent=f.path+' 다운로드';a.download=f.path;card.append(a);}
  if(cut!=null||m.workNotes||m.model||m.webSearchEnabled){const details=document.createElement('details');details.className='message-details';const title=document.createElement('summary');title.textContent='작업·검토 상세'+(m.model?' · 모델과 사용량':'');details.append(title);
    if(m.workNotes){const notes=document.createElement('div');notes.className='body';renderText(notes,m.workNotes);details.append(notes);}
    if(cut!=null){const extra=document.createElement('div');extra.className='body';renderText(extra,m.text.slice(cut));details.append(extra);}
    if(m.model){const usage=document.createElement('p');usage.className='usage';usage.textContent=m.model+(m.reasoningEffort?' · 사고 '+m.reasoningEffort:'')+(Number.isFinite(m.inputTokens)?` · 입력 ${m.inputTokens} / 출력 ${m.outputTokens??'미확인'} 토큰`:'')+(m.mode==='subscription'?' · 구독 사용량 적용':m.costUSD!=null?` · 추정 $${m.costUSD.toFixed(5)}`:'')+(m.truncated?' · 생성 한도 도달':'');details.append(usage);}
    if(m.webSearchEnabled){const research=document.createElement('p');research.className='usage';research.textContent=`검색 ${m.webSearchCount||0}회 · 페이지 확인 ${m.webFetchCount||0}회`;details.append(research);}card.append(details);
  }
  if(Array.isArray(m.sources)&&m.sources.length){const sources=document.createElement('details');sources.className='sources message-details';const title=document.createElement('summary');title.textContent=`참고 자료 ${m.sources.length}개`;sources.append(title);for(const href of m.sources.slice(0,12)){try{const url=new URL(href);if(url.protocol!=='https:'||url.username||url.password)continue;const a=document.createElement('a');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=url.hostname+url.pathname;sources.append(a);}catch{}}card.append(sources);}
  return card;
}
function render(){
  const log=$('log'),oldTop=log.scrollTop,follow=log.scrollHeight-log.clientHeight-oldTop<100||!renderedMessages.length||renderedRoom!==currentRoom;
  const append=renderedRoom===currentRoom&&renderedMessages.length<=messages.length&&renderedMessages.every((m,i)=>m===messages[i]);
  const from=append?renderedMessages.length:0;if(!append)log.querySelectorAll('.bubble').forEach(e=>e.remove());
  $('welcome').hidden=messages.length>0;for(const m of messages.slice(from))log.append(messageCard(m));
  if(follow){if(from<messages.length||!append){const target=[...log.querySelectorAll('.bubble[data-speaker]')].findLast(e=>e.dataset.speaker!=='사용자')||log.lastElementChild;if(target)log.scrollTop=target.getBoundingClientRect().top-log.getBoundingClientRect().top+log.scrollTop-20;}unreadReplies=0;$('new-replies').hidden=true;}
  else{log.scrollTop=oldTop;unreadReplies+=messages.slice(from).filter(m=>m.speaker!=='사용자'&&m.type!=='goal').length;if(unreadReplies){$('new-replies').textContent=`새 답변 ${unreadReplies}개 · 최근으로 ↓`;$('new-replies').hidden=false;}}
  renderedMessages=messages.slice();renderedRoom=currentRoom;
  if(!running)$('send').textContent=messages.length?'의견 보내기 →':'회의 시작 →';
  $('conversation-count').textContent=messages.length?`대화 ${messages.filter(m=>m.type!=='goal').length}개`:'아직 시작하지 않은 회의';
  const total=messages.reduce((sum,m)=>sum+(m.costUSD||0),0),unknown=messages.some(m=>m.mode==='live'&&(m.error||m.costUSD==null));
  $('composer').dataset.mode=$('mode').value;
  $('cost').textContent=$('mode').value==='subscription'?'GPT · Claude 구독 연결':`API 비용 추정 $${total.toFixed(4)}${unknown?' + 미확인 비용':''}`;
}
function searchState(){$('web-search').disabled=running||$('mode').value!=='subscription';$('search-hint').textContent=$('mode').value==='subscription'?'조사가 필요하면 검색합니다. 검색어는 외부 검색 서비스로 전송됩니다.':'웹 검색 연결은 현재 기존 구독 모드에서 사용할 수 있습니다.';}
function state(active){running=active;for(const id of ['send','clear','mode','review','workflow','writer','refresh','refresh-results','home','save-project','logout','resume-job','goal-minutes','goal-calls','team-minutes','team-turns','team-new','team-focus','team-execution'])$(id).disabled=active;$('save-project').disabled=active||config?.room?.kind==='chat';if(config?.room?.kind==='chat')$('review').disabled=true;searchState();document.querySelectorAll('[name=participant],[name=file]').forEach(e=>e.disabled=active);$('stop').hidden=!active;$('send').textContent=active?'작업 중':messages.length?'의견 보내기 →':'회의 시작 →';}
let executionProgress=null;
function renderProgress(){
  $('execution-progress').hidden=!executionProgress;if(!executionProgress)return;
  const view=progressView(executionProgress);$('execution-progress').dataset.state=view.state;
  const label=executionProgress.finalLabel?goalLabels[executionProgress.finalLabel]:'';
  const title=view.title+(label?' · '+label:'');if($('progress-title').textContent!==title)$('progress-title').textContent=title;
  const backups=Object.values(executionProgress.git||{}),failed=backups.some(b=>b.status==='failed'),saving=backups.some(b=>b.status==='pushing');$('git-badge').textContent=failed?'GitHub 저장 실패':saving?'GitHub 저장 중':backups.length?'GitHub 저장 확인':'';$('git-badge').dataset.status=failed?'failed':saving?'pushing':'pushed';
  $('progress-meta').textContent=[view.elapsed,view.answers,view.connection].join(' · ');
  $('progress-agents').replaceChildren();
  for(const agent of view.agents){const row=document.createElement('div');row.className='progress-agent';const name=document.createElement('strong');name.textContent=agent.speaker;const detail=document.createElement('span');detail.textContent=agent.detail;const note=document.createElement('small');note.textContent=agent.note;row.append(name,detail,note);$('progress-agents').append(row);}
  const sync=executionProgress.git||{},signature=JSON.stringify(sync);
  if($('git-sync').dataset.snapshot!==signature){$('git-sync').dataset.snapshot=signature;$('git-sync').replaceChildren();if(failed){$('progress-detail').hidden=false;$('toggle-progress').setAttribute('aria-expanded','true');$('toggle-progress').textContent='접기';}for(const [scope,data] of Object.entries(sync)){
    const row=document.createElement('p');row.className='git-sync-row';row.dataset.status=data.status;
    row.textContent=(scope==='team'?'팀 작업':'회의록·공유 결과')+' · '+(data.status==='pushed'?`마지막 GitHub 푸시 확인 · ${data.branch} · ${data.commit}`:data.status==='failed'?'GitHub 저장 실패 · '+data.text:'GitHub 저장 중…');
    if(data.status==='pushed'&&data.url){try{const url=new URL(data.url);if(url.protocol==='https:'&&url.hostname==='github.com'&&!url.username&&!url.password){const a=document.createElement('a');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent='GitHub에서 보기';row.append(' ',a);}}catch{}}
    $('git-sync').append(row);
  }}
  $('progress-hint').textContent=view.state==='running'?'맥에서 작업이 실행 중입니다. 세부 상태는 CLI가 실제로 보고한 활동만 표시합니다.':view.state==='unknown'?(executionProgress.pausedAt?'자동 조회를 멈췄습니다. 이전 작업 다시 조회로 맥의 접수·실행 여부를 확인하세요.':'작업은 맥에서 계속될 수 있습니다. 연결 상태와 AI 실행 상태는 별개입니다.'):executionProgress.terminal==='done'?'이번 실행이 끝났습니다. 종료 사유와 결과물을 확인하세요.':'종료 사유를 확인한 뒤 다시 시작하거나 이전 작업을 조회하세요.';
}
function startProgress(startedAt=null){executionProgress=newProgress(startedAt);executionProgress.staleAfterMs=45000;executionProgress.git=JSON.parse(JSON.stringify(config?.gitSync||{}));if(localServer)executionProgress.staleAfterMs=30000;renderProgress();}
function progressFailure(terminal='unknown'){if(!executionProgress)return;if(terminal==='unknown'){executionProgress.connection='offline';if(!running)executionProgress.pausedAt=Date.now();}else{executionProgress.terminal=terminal;executionProgress.finishedAt=Date.now();for(const a of Object.values(executionProgress.agents))a.active=false;}renderProgress();}
setInterval(()=>{if(executionProgress&&!executionProgress.terminal)renderProgress();},1000);
function selected(){return [...document.querySelectorAll('[name=participant]:checked')].map(e=>e.value);}
function updateWriter(){
  const chat=config?.room?.kind==='chat';
  for(const option of $('workflow').options)option.disabled=chat&&option.value!=='discuss';
  if(chat)$('workflow').value='discuss';
  if(chat){$('review').checked=true;$('review').disabled=true;}else $('review').disabled=running;
  const previous=$('writer').value||preferences.writer;$('writer').replaceChildren();
  for(const id of selected()){const option=document.createElement('option');option.value=id;option.textContent=config.participants.find(p=>p.id===id).name;$('writer').append(option);}
  if(selected().includes(previous))$('writer').value=previous;
  $('writer-field').hidden=!['draft','files','goal','team'].includes($('workflow').value);
  $('writer-field').firstChild.textContent=$('workflow').value==='team'?'먼저 시작할 에이전트':'초안 작성자';
  if(config){const available=config.pcWork?.available===true;$('team-execution').querySelector('[value=pc]').disabled=!available;if(!available)$('team-execution').value='project';$('pc-work-hint').textContent=available?`프로젝트 작업 트리와 ${config.pcWork.directory}에서 실행합니다. 패키지 설치·네트워크 사용 가능. GUI 앱 제어는 연결되지 않았습니다. 추가 폴더는 Git 자동 저장 대상이 아닙니다.`:'현재 워커에서는 맥 직접 작업을 지원하지 않습니다.';}
  $('team-budget').hidden=$('workflow').value!=='team';$('review').closest('label').hidden=$('workflow').value==='team';
  for(const option of $('team-turns').options)option.disabled=$('team-focus').value==='research'&&Number(option.value)<8;
  if($('team-focus').value==='research'&&Number($('team-turns').value)<8)$('team-turns').value='16';
  $('goal-budget').hidden=$('workflow').value!=='goal';
  if(config)$('policy-runtime-status').textContent=config.collaborationPolicy?.version===1?'이 맥 워커에 기본 규칙이 적용되어 있습니다.':'맥 워커를 업데이트해야 이 기본 규칙으로 실행할 수 있습니다.';
  if(config)$('room-summary').textContent=selected().map(id=>config.participants.find(p=>p.id===id)?.name||id).join(' · ')+(chat?' · 토론 후 GPT 최종 답변':$('workflow').value==='team'?' · '+($('team-focus').value==='research'?'리서치·기획':'구현·테스트')+($('team-execution').value==='pc'?' · 맥 직접 작업':' · 프로젝트 제한'):' · 함께 대화 중');
  $('limits').textContent=config?.room?.kind==='chat'?'두 AI 독립 제안 → 상호 검토 → GPT 최종 답변 · 최대 5회 호출. 문서 요청 시 Markdown·텍스트 다운로드.':$('workflow').value==='team'?($('team-focus').value==='research'?'시간·차례 예산 안에서 조사·대안·반론·보완을 계속합니다. 파일 수정이 없다고 3차례 만에 끝내지 않습니다. 근거·분석·기획 파일과 두 사람의 검토가 필요합니다.':'두 에이전트가 설정한 시간·차례 안에서 교대로 구현하고 확인합니다.'):$('workflow').value==='goal'?'목표 실행은 설정한 시간·호출 예산 안에서 반복합니다. 실제 테스트와 다른 AI 검토를 거쳐 종료 상태를 남깁니다.':$('workflow').value==='files'?'구독 참가자 2명 · 최대 5회 호출 · 검토 필수. 파일은 별도 폴더에 저장하며 원본에 적용하지 않습니다.':'한 번에 최대 6회 호출. 자동 반복하지 않습니다. 원본 파일은 수정하지 않습니다.';
}
function showParticipants(preserve=false){
  const prior=selected(),mode=$('mode').value,people=mode==='subscription'?config.local:config.participants;
  $('participants').replaceChildren();
  for(const p of people){
    const label=document.createElement('label');label.className='person';const input=document.createElement('input');input.type='checkbox';input.name='participant';input.value=p.id;
    input.checked=preserve?prior.includes(p.id):mode==='demo'||p.ready;input.onchange=updateWriter;label.append(input);
    const name=document.createElement('strong');name.textContent=p.name;label.append(name);
    const sub=document.createElement('small');sub.textContent=mode==='subscription'?`${p.status} · 요청 ${p.model}${p.reasoningEffort?' · 사고 '+p.reasoningEffort:''}`:mode==='demo'?'실제 AI 호출 없음':`${p.model} · ${p.ready?'API 키 설정됨':'API 키 필요'}`;label.append(sub);$('participants').append(label);
  }
  updateWriter();searchState();render();
}
async function refresh(preserve=true){
  const roomId=currentRoom;
  $('refresh').disabled=true;
  try{const response=await api('/api/config');if(!response.ok)throw new Error('연결 상태를 읽지 못했습니다.');const data=await response.json();if(currentRoom!==roomId)return;config=data;showParticipants(preserve);$('project-name').textContent=`자료 폴더: ${config.projectName}`;
    $('status').textContent=$('mode').value==='subscription'?`구독 연결 준비 ${config.local.filter(p=>p.ready).length}/3 · 로그인한 참가자를 선택해 시작하세요.`:'연결 상태를 갱신했습니다.';
  }catch(error){$('status').textContent=error.message;}finally{$('refresh').disabled=running;}
}

async function refreshResults(){
  const roomId=currentRoom;
  try{
    const response=await api('/api/deliverables');const data=await response.json();if(currentRoom!==roomId)return;if(!response.ok)throw new Error(data.error);
    $('deliverables').replaceChildren();
    if(!data.items.length){$('deliverables').textContent='아직 저장된 파일이 없습니다.';return;}
    for(const item of data.items){
      const card=document.createElement('details');card.className='result';const title=document.createElement('summary');title.textContent=item.task.slice(0,70);card.append(title);
      const info=document.createElement('p');const actor=id=>config?.participants.find(p=>p.id===id)?.name||id;info.textContent=`작성: ${actor(item.writer)} · 검토: ${(item.participants||[]).filter(id=>id!==item.writer).map(actor).join(', ')}\n`+new Date(item.createdAt).toLocaleString('ko-KR')+' · '+(goalLabels[item.status]|| (item.status==='revised'?'검토 반영 수정본 · 재검토 전':item.status==='draft'?'검토 전 초안':'작성 시작'));card.append(info);
      for(const version of item.versions){
        const button=document.createElement('button');button.className='secondary';button.textContent=(version==='final'?'수정본':'초안')+' 파일 보기';const contents=document.createElement('div');card.append(button,contents);
        button.onclick=async()=>{
          button.disabled=true;
          try{
            const url=`/api/deliverables/${item.id}/${version}/bundle`;const response=await api(url);if(!response.ok)throw new Error('파일을 읽지 못했습니다.');const bundle=await response.json();contents.replaceChildren();
            const summary=document.createElement('p');summary.textContent=bundle.summary;contents.append(summary);
            const all=document.createElement('a');all.href=apiUrl(url);all.textContent='전체 파일 묶음(JSON) 다운로드';all.className='result-link';contents.append(all);
            for(const file of bundle.files){const detail=document.createElement('details');const name=document.createElement('summary');name.textContent=file.path;detail.append(name);const link=document.createElement('a');link.className='result-link';link.href=apiUrl(`/api/deliverables/${item.id}/${version}/file?path=${encodeURIComponent(file.path)}`);link.textContent='파일 다운로드';detail.append(link);const preview=document.createElement('pre');preview.textContent=file.content;detail.append(preview);contents.append(detail);}
          }catch(error){contents.textContent=error.message;}finally{button.disabled=false;}
        };
      }
      $('deliverables').append(card);
    }
  }catch(error){$('deliverables').textContent=error.message;}
}

function onEvent(e,mode,workflow,defer=false){
  if(!executionProgress)startProgress();
  progressEvent(executionProgress,e);if(['pending','activity','answer','error','goal','done','heartbeat','git'].includes(e.type)){if(localServer){executionProgress.checkedAt=Date.now();executionProgress.connection='online';}renderProgress();}
  if(e.type==='pending')$('status').textContent=`${stage({...e,workflow})} 진행 중 · ${e.speaker}`;
  if(e.type==='answer'||e.type==='error'||e.type==='goal'||e.type==='summary'){messages.push({...e,mode,workflow,error:e.type==='error'});if(!defer){save();render();}}
  if(e.type==='notice')$('status').textContent=e.text;
  if(e.type==='goal')$('status').textContent=e.final?`${workflow==='team'?'팀 작업':'목표 실행'} 종료 · ${goalLabels[e.status]||e.status}`:e.text;
  if(e.type==='deliverable'){refreshResults();}
  if(e.type==='artifact'){artifactLink(e);try{localStorage.setItem('ideas-artifact:'+currentRoom,JSON.stringify({id:e.id}));}catch{}}
  if(e.type==='done'){$('status').textContent=['goal','team'].includes(workflow)?`${workflow==='team'?'팀 작업':'목표 실행'} 종료 · ${goalLabels[messages.findLast(m=>m.type==='goal'&&m.final)?.status]||'결과 확인 필요'}`:'회의가 끝났습니다. 결과물을 다운로드하거나 다음 방향을 입력하세요.';}
}
async function remoteJson(route,options){const response=await fetch(route,{...options,signal:options?.signal||AbortSignal.timeout(15000)});let data;try{data=await response.json();}catch{throw new Error('원격 연결 응답을 읽지 못했습니다. 잠시 후 다시 조회하세요.');}if(!response.ok){if(response.status===401)showLogin();const error=new Error(data.error||'원격 요청에 실패했습니다.');error.status=response.status;throw error;}return data;}
async function pollJob(id,onUpdate){
  let cursor=0,failures=0,idleRounds=0,previousStatus;
  while(true){
    if(document.hidden)await waitForPoll(document);
    let job;try{job=await remoteJson(`/api/jobs/${id}?after=${cursor}`);failures=0;}catch(error){progressFailure();if(error.status===401)throw new Error('로그인이 만료됐습니다. 다시 로그인한 뒤 이전 작업을 조회하세요.');if(error.status===404){localStorage.removeItem('ideas-pending-job');$('resume-job').hidden=true;remoteJob=null;throw error;}if(++failures>=5)throw new Error(error.message+' 작업은 맥에서 계속 실행될 수 있습니다. 상단의 이전 작업 다시 조회를 누르세요.');$('status').textContent=`결과 연결 재시도 ${failures}/5 · 맥의 작업 완료 여부는 아직 확인되지 않았습니다.`;await waitForPoll(document,pollDelay(failures));continue;}
    idleRounds=hasJobUpdate(previousStatus,job)?0:idleRounds+1;previousStatus=job.status;
    await onUpdate?.(job);if(executionProgress&&job.type==='meeting'){progressJob(executionProgress,job);renderProgress();}cursor=job.cursor;
    if(['done','failed','cancelled','interrupted'].includes(job.status)){localStorage.removeItem('ideas-pending-job');$('resume-job').hidden=true;remoteJob=null;if(job.status!=='done')throw new Error(jobFailureMessage(job));return job.result;}
    await waitForPoll(document,pollDelay(idleRounds));
  }
}
async function submitRemoteJob(type,request,onUpdate){
  const id=crypto.randomUUID();remoteJob=id;localStorage.setItem('ideas-pending-job',id);$('resume-job').hidden=false;
  try{await submitJobOnce(remoteJson,id,type,request);}catch(error){if(['rejected','not_submitted'].includes(error.submissionState)){remoteJob=null;localStorage.removeItem('ideas-pending-job');$('resume-job').hidden=true;}throw error;}
  return pollJob(id,onUpdate);
}
$('composer').addEventListener('submit',async event=>{
  event.preventDefault();if(running||!config)return;
  const text=$('message').value.trim(),ids=selected(),mode=$('mode').value,workflow=$('workflow').value;
  if(!text)return;
  if(workflow==='team'&&(mode!=='subscription'||ids.length!==2||ids.some(id=>!['gpt','claude'].includes(id)))){$('status').textContent='팀 모드는 구독 연결의 GPT와 Claude를 함께 선택하세요.';return;}
  if(['files','goal'].includes(workflow)&&(mode!=='subscription'||ids.length!==2||!$('review').checked)){$('status').textContent='파일 협업은 구독 참가자 2명을 선택하고 다른 참가자의 검토를 켜세요.';return;}
  if(!ids.length){$('status').textContent='참가자를 한 명 이상 선택하세요.';return;}
  if(config.room?.kind==='chat'&&(ids.length!==2||!ids.includes('gpt')||!ids.includes('claude'))){$('status').textContent='대화방은 GPT와 Claude를 함께 선택하세요. GPT가 최종 답변을 작성합니다.';return;}
  const people=mode==='subscription'?config.local:config.participants;
  if(mode!=='demo'&&ids.some(id=>!people.find(p=>p.id===id).ready)){$('status').textContent=mode==='subscription'?'선택한 참가자의 계정으로 CLI에 로그인하고 상태를 새로고침하세요.':'선택한 참가자의 API 키를 .env에 설정하고 서버를 재시작하세요.';return;}
  // Seed a new team with the recent discussion; resumed teams also keep their own durable record.
  const recentContext=boundedHistory(messages.filter(m=>!m.error&&m.mode!=='demo'&&(m.type!=='goal'||m.final)),text);
  const history=workflow==='team'?[]:recentContext.history.slice(0,-1);
  if(workflow==='team'){let remaining=Math.max(0,23000-text.length);for(const m of messages.filter(m=>!m.error&&m.mode!=='demo'&&m.type!=='goal').slice(-8).reverse()){if(remaining<100)break;const excerpt=m.text.slice(0,Math.min(3000,remaining));history.unshift({speaker:m.speaker,text:excerpt});remaining-=excerpt.length;}}
  history.push({speaker:'사용자',text});
  if(history.length>100||history.reduce((n,m)=>n+m.text.length,0)>24000){$('status').textContent='대화가 길어졌습니다. 회의록을 내보낸 후 새 회의를 시작하세요.';return;}
  const files=[...document.querySelectorAll('[name=file]:checked')].map(e=>e.value);
  if(files.length>8){$('status').textContent='자료 파일은 최대 8개입니다.';return;}
  controller=new AbortController();startProgress(new Date().toISOString());state(true);$('status').textContent=mode==='subscription'?'구독 CLI를 호출합니다. 앱 화면을 조작하지 않습니다.':mode==='live'?'별도 과금 API 호출을 시작합니다.':'무료 데모를 시작합니다.';
  let failures=0,lastNotice='';$('artifact').hidden=true;
  try{
    const request={roomId:currentRoom,history,historyWindowed:workflow!=='team'&&recentContext.windowed,participants:ids,mode,review:$('review').checked,workflow,writer:$('writer').value,files,webSearch:mode==='subscription'&&$('web-search').checked,...(workflow==='goal'?{budget:{minutes:Number($('goal-minutes').value),maxCalls:Number($('goal-calls').value)}}:{}),...(workflow==='team'?{execution:$('team-execution').value,teamFocus:$('team-focus').value,budget:{minutes:Number($('team-minutes').value),maxTurns:Number($('team-turns').value)},newTeam:$('team-new').checked}:{})};
    if(!localServer){
      messages.push({speaker:'사용자',text,mode,workflow});save();render();$('message').value='';setComposerOpen(false);$('status').textContent=workflow==='team'?`맥에서 팀 작업 시작 · 최대 ${request.budget.minutes}분 / ${request.budget.maxTurns}차례. 웹을 닫아도 맥에서 진행하며 나중에 다시 조회할 수 있습니다.`:workflow==='goal'?`맥에서 목표 실행 시작 · 최대 ${request.budget.minutes}분 / ${request.budget.maxCalls}회. 웹을 닫아도 맥에서 진행하며 나중에 다시 조회할 수 있습니다.`:'질문 전송 중 · 맥 접수 확인을 기다리고 있습니다.';
      await submitRemoteJob('meeting',request,job=>{for(const e of job.events){if(e.type==='error')failures++;if(e.type==='notice')lastNotice=e.text;onEvent(e,mode,workflow,true);}save();render();});
      if(failures||lastNotice)$('status').textContent=`회의 종료${failures?` · 실패한 응답 ${failures}개`:''}${lastNotice?` · ${lastNotice}`:''}`;return;
    }
    const response=await api('/api/meeting',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request),signal:controller.signal});
    if(!response.ok){const data=await response.json();throw new Error(data.error);}
    messages.push({speaker:'사용자',text,mode,workflow});save();render();$('message').value='';setComposerOpen(false);
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',doneEvent=false;
    while(true){const {done,value}=await reader.read();buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index);buffer=buffer.slice(index+1);if(line){const e=JSON.parse(line);if(e.type==='done')doneEvent=true;if(e.type==='error')failures++;if(e.type==='notice')lastNotice=e.text;onEvent(e,mode,workflow);}}if(done)break;}
    if(!doneEvent)throw new Error('회의가 완료되지 않았습니다. 응답이 남아 있으면 회의록을 내보내세요.');
    if(failures||lastNotice)$('status').textContent=`회의 종료${failures?` · 실패한 응답 ${failures}개`:''}${lastNotice?` · ${lastNotice}`:''}`;
  }catch(error){if(['rejected','not_submitted'].includes(error.submissionState)){const last=messages.at(-1);if(last?.speaker==='사용자'&&last.text===text){messages.pop();save();render();}$('message').value=text;setComposerOpen(true);}progressFailure(localServer?(error.name==='AbortError'?'cancelled':'failed'):['rejected','not_submitted'].includes(error.submissionState)?'not_submitted':'unknown');if(executionProgress&&!executionProgress.terminal)executionProgress.pausedAt=Date.now();$('status').textContent=error.name==='AbortError'?'회의를 중단했습니다. 이미 사용한 계정 한도나 API 비용은 되돌릴 수 없습니다.':error.message;}
  finally{state(false);}
});
$('stop').onclick=async()=>{if(localServer)controller?.abort();else if(remoteJob){try{await remoteJson(`/api/jobs/${remoteJob}/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});$('status').textContent='맥에 중단을 요청했습니다.';}catch(error){$('status').textContent=error.message;}}};
$('refresh-results').onclick=refreshResults;
$('refresh').onclick=()=>refresh(false);
$('team-focus').onchange=updateWriter;
$('workflow').onchange=()=>{if(['files','goal'].includes($('workflow').value))$('review').checked=true;updateWriter();};
for(const id of ['mode','workflow','writer','review','web-search','team-focus','team-execution'])$(id).addEventListener('change',savePreferences);
$('mode').onchange=()=>{if(config)showParticipants();$('status').textContent=$('mode').value==='subscription'?'기존 계정으로 로그인한 CLI를 사용합니다. API 키를 사용하지 않습니다.':$('mode').value==='demo'?'무료 데모 · 실제 AI 답변을 생성하지 않습니다.':'API 모드 · 대화와 선택한 자료를 전송하고 별도 과금합니다.';};
$('example').onclick=()=>{$('message').value='나와 AI 동료들이 일주일 동안 함께 시도할 생산적인 실험 3개를 제안해줘. 하루에 30분만 쓸 수 있어.';setComposerOpen(true);};
$('clear').onclick=async()=>{if(messages.length&&!confirm('현재 대화를 새로 시작할까요? 이미 저장한 회의록과 결과 파일은 남습니다.'))return;try{const response=await api('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reset:true})});if(!response.ok)throw new Error((await response.json()).error);messages=[];executionProgress=null;renderProgress();save();render();$('artifact').hidden=true;localStorage.removeItem('ideas-artifact:'+currentRoom);$('status').textContent='새 대화를 시작하세요.';}catch(error){$('status').textContent=error.message;}};
$('export').onclick=()=>{const markdown='# IDEAS 공동 회의록\n\n'+messages.map(m=>`## ${m.speaker} · ${m.mode==='demo'?'데모':m.speaker==='사용자'?'사용자':stage(m)}${m.error?' · 오류':''}\n\n${m.text}\n${m.model?'\n모델: '+m.model:''}`).join('\n\n');const url=URL.createObjectURL(new Blob([markdown],{type:'text/markdown;charset=utf-8'}));const link=document.createElement('a');link.href=url;link.download='ideas-meeting.md';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
const localServer=['127.0.0.1','localhost','::1','[::1]'].includes(location.hostname)&&!document.querySelector('meta[name="ideas-hosting"][content="static"]');
async function loadFiles(){
  const roomId=currentRoom;
  $('files').replaceChildren();try{const response=await api('/api/files');const data=await response.json();if(currentRoom!==roomId)return;if(!response.ok)throw new Error(data.error);for(const name of data.files){const label=document.createElement('label');label.className='file';const input=document.createElement('input');input.type='checkbox';input.name='file';input.value=name;const text=document.createElement('span');text.textContent=name;label.append(input,text);$('files').append(label);}}catch(error){$('files').textContent=error.message;}
}
async function loadRooms(){
  const response=await fetch('/api/rooms');if(response.status===401&&!localServer){showLogin();throw new Error('세션이 만료됐습니다. 다시 로그인하세요.');}if(!response.ok)throw new Error('회의실 목록을 읽지 못했습니다.');rooms=(await response.json()).items;$('room-grid').replaceChildren();
  for(const room of rooms){const card=document.createElement('article');card.className='room-card';const kind=document.createElement('span');kind.className='room-kind';kind.textContent=room.kind==='platform'?'회의실 프로그램 개발':room.kind==='chat'?'대화방':'프로젝트 작업 공간';const title=document.createElement('h2');title.textContent=room.name;const root=document.createElement('code');root.textContent=room.kind==='chat'?'GitHub 연결 없이 대화하기':room.root;const status=document.createElement('p');status.textContent=room.kind==='chat'?'대화는 맥에 자동 저장됩니다.':room.git.branch?`${room.git.branch} · 변경 ${room.git.changes}개 · ${room.git.commit}`:'Git 상태 확인 필요';card.append(kind,title,root,status);if(room.repo){const repo=document.createElement('a');repo.href=room.repo;repo.target='_blank';repo.rel='noopener noreferrer';repo.textContent=room.repo.replace('https://github.com/','');card.append(repo);}const button=document.createElement('button');button.textContent='회의실 열기 →';button.onclick=()=>openRoom(room.id);card.append(button);$('room-grid').append(card);}
  $('dashboard-status').textContent=`연결된 회의실 ${rooms.length}개 · 방마다 자료·대화·결과가 분리됩니다.`;$('worker-state').textContent=localServer?'로컬 맥 워커 연결됨':'원격 맥 워커 연결됨';
}
async function openRoom(id,{autoResume=true,allowRunning=false}={}){
  if(running&&!allowRunning)return;executionProgress=null;renderProgress();currentRoom=id;config=null;$('dashboard').hidden=true;$('room-view').hidden=false;$('artifact').hidden=true;$('message').value='';setComposerOpen(false,{restoreFocus:false});location.hash='room='+id;
  messages=[];render();$('participants').replaceChildren();$('files').replaceChildren();$('deliverables').replaceChildren();$('status').textContent='이 회의실의 대화와 자료를 읽고 있습니다.';
  const room=rooms.find(r=>r.id===id);for(const option of $('workflow').options)option.disabled=room.kind==='chat'&&option.value!=='discuss';if(room.kind==='chat')$('workflow').value='discuss';$('save-project').hidden=room.kind==='chat';$('save-project').disabled=room.kind==='chat';if(room.kind==='project'&&preferences.workflowVersion!==2){$('workflow').value='team';$('team-focus').value='research';$('web-search').checked=true;}else if(room.kind!=='project'&&$('workflow').value==='team')$('workflow').value='discuss';$('room-title').textContent=room.name;$('active-room-name').textContent=room.name;$('active-room-path').textContent=room.kind==='chat'?'대화방 · GitHub 연결 없음':room.root;$('git-state').textContent=room.kind==='chat'?'대화는 맥에 자동 저장됩니다.':room.git.branch?`${room.git.branch} · 변경 ${room.git.changes}개`:'Git 상태 확인 필요';
  const discussOption=[...$('workflow').options].find(o=>o.value==='discuss');discussOption.textContent=room.kind==='chat'?'대화 · 두 AI 토론 → GPT 최종 답변':'짧은 토론 · 독립 제안 → 1회 검토';if(room.kind==='chat')$('review').checked=true;
  try{const response=await api('/api/session');if(!response.ok)throw new Error();const data=await response.json();if(currentRoom!==id)return;messages=data.messages;if(!messages.length){const key=id==='platform'?'ideas-room':'ideas-room:'+id;try{messages=JSON.parse(localStorage.getItem(key)||'[]');}catch{messages=[];}}}catch{if(currentRoom!==id)return;messages=[];$('status').textContent='저장된 대화를 읽지 못했습니다.';}
  try{artifactLink(JSON.parse(localStorage.getItem('ideas-artifact:'+id)||(id==='platform'?localStorage.getItem('ideas-artifact'):'null')||'null'));}catch{}
  render();await refresh(false);await Promise.all([refreshResults(),loadFiles()]);
  if(currentRoom!==id)return;
  if(!localServer&&autoResume){try{const auth=await remoteJson('/api/auth/status?roomId='+encodeURIComponent(id));const jobId=auth.activeJob?.type==='meeting'&&auth.activeJob.roomId===id?auth.activeJob.id:auth.latestMeeting?.id;if(jobId){localStorage.setItem('ideas-pending-job',jobId);void resumeMeetingJob(jobId,false);}}catch(error){$('status').textContent=error.message;}}
}
let googlePreparing=false,googlePrepared=false,googleScriptPromise,googlePopupTimer;
function loadGoogleScript(){
  if(window.google?.accounts?.id)return Promise.resolve();
  if(googleScriptPromise)return googleScriptPromise;
  googleScriptPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;
    const timer=setTimeout(()=>{script.remove();googleScriptPromise=null;reject(new Error('Google 로그인 로딩이 지연됩니다. 다시 시도하거나 비밀번호로 로그인하세요.'));},15000);
    script.onload=()=>{clearTimeout(timer);resolve();};script.onerror=()=>{clearTimeout(timer);script.remove();googleScriptPromise=null;reject(new Error('Google 로그인 화면을 불러오지 못했습니다. 다시 시도하세요.'));};document.head.append(script);
  });return googleScriptPromise;
}
async function prepareGoogleLogin(force=false){
  if(localServer||googlePreparing||googlePrepared&&!force)return;
  clearTimeout(googlePopupTimer);
  googlePreparing=true;googlePrepared=false;$('google-retry').hidden=true;$('google-login').hidden=false;$('google-button').replaceChildren();$('google-status').textContent='맥 워커 연결과 Google 로그인 설정을 확인하고 있습니다.';
  try{
    const response=await fetch('/api/auth/config',{signal:AbortSignal.timeout(12000)});let auth;try{auth=await response.json();}catch{throw new Error('회의실 중계 연결을 확인하지 못했습니다. 잠시 후 연결 다시 확인을 눌러 주세요.');}if(!response.ok)throw new Error(auth.error||'로그인 설정을 읽지 못했습니다.');
    if(!auth.google?.enabled){$('google-login').hidden=true;$('google-status').textContent='Google 로그인 연결 준비 중입니다. 현재는 회의실 비밀번호로 로그인하세요.';return;}
    $('google-login').hidden=false;$('google-status').textContent='Google 로그인 버튼을 준비하고 있습니다.';
    await loadGoogleScript();window.google.accounts.id.initialize({client_id:auth.google.clientId,nonce:auth.google.nonce,auto_select:false,ux_mode:'popup',use_fedcm_for_button:false,callback:async result=>{
      clearTimeout(googlePopupTimer);
      $('google-status').textContent='Google 계정을 확인하고 있습니다.';
      try{await remoteJson('/api/auth/google',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({credential:result.credential})});googlePrepared=false;await initializeRooms();}
      catch(error){googlePrepared=false;$('google-status').textContent=error.message;$('google-retry').hidden=false;}
    }});
    $('google-button').replaceChildren();window.google.accounts.id.renderButton($('google-button'),{type:'standard',theme:'outline',size:'large',text:'signin_with',locale:'ko',width:280,click_listener:()=>{
      clearTimeout(googlePopupTimer);$('google-status').textContent='Google 로그인 창에서 계정을 선택하세요.';
      googlePopupTimer=setTimeout(()=>{if(!$('login-view').hidden)$('google-status').textContent='Google 창이 열리지 않았다면 이 사이트의 팝업 허용 상태를 확인하거나 로그인 버튼을 다시 준비해 주세요.';},10000);
    }});
    $('password-fallback').open=false;googlePrepared=true;$('google-status').textContent='내 Google 계정을 선택하세요. 로그인 요청은 10분 동안 유효합니다.';$('google-retry').textContent='로그인 버튼 다시 준비';$('google-retry').hidden=false;
  }catch(error){$('google-status').textContent=['TimeoutError','AbortError'].includes(error.name)?'맥 회의실 연결이 지연되어 Google 로그인 버튼을 준비하지 못했습니다. 연결 다시 확인을 눌러 주세요.':error.message;$('google-retry').textContent='회의실 연결 다시 확인';$('google-retry').hidden=false;}
  finally{googlePreparing=false;}
}
$('google-retry').onclick=()=>prepareGoogleLogin(true);
window.addEventListener('online',()=>{if(!$('login-view').hidden&&!googlePrepared)void prepareGoogleLogin(true);});
function showLogin(){void prepareGoogleLogin();$('login-view').hidden=false;$('dashboard').hidden=true;$('room-view').hidden=true;$('logout').hidden=true;$('resume-job').hidden=true;$('worker-state').textContent='회의실 로그인 필요';}
async function initializeRooms(){
  if(!localServer){const auth=await remoteJson('/api/auth/status');$('logout').hidden=false;if(auth.activeJob)localStorage.setItem('ideas-pending-job',auth.activeJob.id);}
  $('login-view').hidden=true;$('dashboard').hidden=false;$('local-access').hidden=true;await loadRooms();const id=new URLSearchParams(location.hash.slice(1)).get('room');if(rooms.some(r=>r.id===id))await openRoom(id);else if(location.hash==='#new-room')$('new-room').click();$('resume-job').hidden=localServer||!localStorage.getItem('ideas-pending-job');
}
$('login-form').onsubmit=async event=>{event.preventDefault();$('login-submit').disabled=true;$('login-status').textContent='맥 워커에 로그인하고 있습니다.';try{await remoteJson('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:$('login-password').value})});$('login-password').value='';await initializeRooms();}catch(error){$('login-status').textContent=error.message;}finally{$('login-submit').disabled=false;}};
$('logout').onclick=async()=>{if(running)return;try{await remoteJson('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});googlePrepared=false;window.google?.accounts?.id.disableAutoSelect();showLogin();messages=[];rooms=[];config=null;$('log').querySelectorAll('.bubble').forEach(e=>e.remove());$('room-grid').replaceChildren();$('login-status').textContent='로그아웃했습니다.';}catch(error){$('status').textContent=error.message;}};
$('home').onclick=async()=>{if(running)return;$('room-view').hidden=true;$('dashboard').hidden=false;history.replaceState(null,'',location.pathname);try{await loadRooms();$('resume-job').hidden=localServer||!localStorage.getItem('ideas-pending-job');}catch(error){$('dashboard-status').textContent=error.message;}};
let repoNameEdited=false,github=null;
const repoSlug=value=>value.toLowerCase().trim().replace(/[^a-z0-9._-]+/g,'-').replace(/^[-._]+|-+$/g,'').slice(0,100);
function roomMode(){
  const chat=$('room-kind').value==='chat',create=!chat&&$('room-mode').value==='create';
  $('room-name').placeholder=chat?'아이디어 나누기':'새 프로젝트 이름';
  $('room-mode-field').hidden=chat;$('room-mode').disabled=chat;
  $('room-repo-name-field').hidden=!create;$('room-repo-field').hidden=chat||create;
  $('room-repo-name').required=create;$('room-repo').required=!chat&&!create;
  $('room-repo-name').disabled=!create;$('room-repo').disabled=chat||create;
  $('connect-room').textContent=chat?'대화방 만들기':create?'만들고 연결':'클론하고 연결';
  $('room-account').hidden=!create;$('connect-room').disabled=create&&github?.ready===false;
  $('room-hint').textContent=chat?'이름만 입력하면 대화를 시작할 수 있습니다. 대화 기록은 맥에 자동 저장되어 다른 기기에서도 이어볼 수 있습니다. GitHub 저장소를 만들거나 파일 작업을 하지 않습니다.':create?'회의실 이름과 저장소 이름을 정하면 GitHub 비공개 저장소 생성 → 맥 홈 폴더에 클론 → 회의실 등록을 한 번에 진행합니다. GitHub에서 미리 만들 필요 없습니다.':'README가 있는 기존 저장소를 작업 컴퓨터로 받아 연결합니다. 기존 폴더는 덮어쓰지 않습니다.';
}
$('room-mode').onchange=()=>{roomMode();if($('room-kind').value==='project'&&$('room-mode').value==='create'&&!github)void checkGithub();};
$('room-kind').onchange=()=>{roomMode();if($('room-kind').value==='project'&&!github)void checkGithub();};roomMode();
// A Korean-only room name has no English slug, so a dated name is suggested instead of an empty required field.
$('room-name').oninput=()=>{if(!repoNameEdited){const d=new Date(),pad=n=>String(n).padStart(2,'0');$('room-repo-name').value=$('room-name').value.trim()?repoSlug($('room-name').value)||`project-${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`:'';}};
$('room-repo-name').oninput=()=>{repoNameEdited=!!$('room-repo-name').value;};
// The account check runs on the computer that does the work, so the form says where the repository will be created.
async function checkGithub(){
  github=null;$('room-account').textContent='GitHub 계정을 확인하는 중입니다.';roomMode();
  try{const response=await fetch('/api/github');github=response.ok?await response.json():{ready:false,error:response.status===404?'작업 컴퓨터(맥)의 회의실이 이전 버전이라 새 프로젝트 만들기를 아직 지원하지 않습니다. 맥에서 IDEAS를 한 번 업데이트(git pull 후 서비스 재시작)해야 합니다.':'GitHub 계정 상태를 확인하지 못했습니다. 회의실 서버를 다시 시작하세요.'};}
  catch{github={ready:false,error:'회의실 서버에 연결하지 못했습니다. 서버가 켜져 있는지 확인하세요.'};}
  $('room-account').textContent=github.ready?`GitHub 계정 ${github.account}에 비공개 저장소로 만들어집니다.`:github.error;roomMode();
}
$('new-room').onclick=()=>{if($('room-form').hidden){$('room-form').reset();repoNameEdited=false;}$('room-kind').value='chat';$('room-mode').value='create';roomMode();$('room-form').hidden=false;$('room-status').textContent='';$('room-name').focus();};$('cancel-room').onclick=()=>{$('room-form').hidden=true;};
$('room-form').onsubmit=async event=>{event.preventDefault();if(running)return;
  // The form skips the browser's silent tooltips; every problem is written under the button instead.
  const invalid=[...$('room-form').querySelectorAll('input')].find(input=>!input.closest('[hidden]')&&!input.checkValidity());
  if(invalid){$('room-status').textContent=`${invalid.closest('label').firstChild.textContent.trim()}: ${invalid.id==='room-repo-name'?'영문·숫자와 - _ . 로 적어 주세요.':invalid.validationMessage}`;invalid.focus();return;}
  // An address with only the account means "make a new repository in my account".
  if($('room-kind').value==='project'&&$('room-mode').value==='connect'&&/^https:\/\/github\.com\/[A-Za-z0-9-]+\/?$/.test($('room-repo').value.trim())){$('room-mode').value='create';if(!$('room-repo-name').value)$('room-name').oninput();roomMode();}
  if($('room-kind').value==='project'&&$('room-mode').value==='create'&&github&&!github.ready){$('room-status').textContent=github.error;return;}state(true);$('stop').hidden=true;$('connect-room').disabled=true;$('new-room').disabled=true;const chat=$('room-kind').value==='chat',create=!chat&&$('room-mode').value==='create',where=localServer?'이 컴퓨터':'맥';$('room-status').textContent=chat?'대화방을 만들고 있습니다…':create?'GitHub에 저장소를 만들고 있습니다…':'저장소를 받아 오고 있습니다…';$('dashboard-status').textContent=chat?'대화방을 만들고 있습니다…':create?`내 GitHub에 비공개 저장소를 만들고 ${where}로 받아 연결하고 있습니다. 1~2분 걸릴 수 있습니다.`:`${where}에서 저장소를 클론하고 연결하고 있습니다. 네트워크에 따라 1~2분 걸릴 수 있습니다.`;try{const request=chat?{name:$('room-name').value,kind:'chat'}:create?{name:$('room-name').value,kind:'project',create:true,repoName:$('room-repo-name').value}:{name:$('room-name').value,kind:'project',repo:$('room-repo').value};let data;if(localServer){const response=await fetch('/api/rooms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});data=await response.json();if(!response.ok)throw new Error(data.error);}else data=await submitRemoteJob('connect-room',request);await loadRooms();$('room-form').hidden=true;state(false);await openRoom(data.room.id);}catch(error){$('dashboard-status').textContent=error.message;$('room-status').textContent=error.message;}finally{state(false);$('connect-room').disabled=false;$('new-room').disabled=false;roomMode();}};
$('save-project').onclick=async()=>{if(running)return;state(true);$('stop').hidden=true;$('status').textContent='맥에서 이 프로젝트의 대화·결과를 검사하고 커밋·푸시하고 있습니다.';try{let data;if(localServer){const response=await api('/api/room-save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({roomId:currentRoom})});data=await response.json();if(!response.ok)throw new Error(data.error);}else data=await submitRemoteJob('save-room',{roomId:currentRoom});$('status').textContent=`GitHub 저장 완료 · ${data.branch} · ${data.commit} · 변경 파일 ${data.files}개${data.team?` · 팀 ${data.team.branch} (${data.team.commit}) 저장 확인`:''}`;await loadRooms();const room=rooms.find(r=>r.id===currentRoom);$('git-state').textContent=`${room.git.branch} · 변경 ${room.git.changes}개 · ${room.git.commit}`;}catch(error){$('status').textContent=error.message;}finally{state(false);}};
let resumingJob=false;
async function resumeMeetingJob(id,open=true){
  if(running||resumingJob)return;resumingJob=true;state(true);
  try{
    const job=await remoteJson(`/api/jobs/${id}?after=0`);
    if(job.type==='meeting'){
      if(open){await loadRooms();await openRoom(job.roomId,{autoResume:false,allowRunning:true});}
      messages=replayHistory(messages,job.history,job.mode,job.workflow);render();startProgress(job.createdAt);state(true);remoteJob=id;
      await pollJob(id,data=>{for(const e of data.events)onEvent(e,job.mode,job.workflow,true);save();render();});
    }else{remoteJob=id;await pollJob(id);await loadRooms();$('dashboard-status').textContent='이전 작업 결과를 확인했습니다.';}
  }catch(error){progressFailure();if(error.status===404){localStorage.removeItem('ideas-pending-job');$('resume-job').hidden=true;remoteJob=null;progressFailure('not_submitted');}else if(executionProgress&&!executionProgress.terminal)executionProgress.pausedAt=Date.now();$('status').textContent=error.message;$('dashboard-status').textContent=error.message;}finally{resumingJob=false;state(false);}
}
$('resume-job').onclick=()=>{const id=localStorage.getItem('ideas-pending-job');if(id)void resumeMeetingJob(id);};
const tools=$('room-tools');
function openTools(kind){$('settings-content').hidden=kind!=='settings';$('results-content').hidden=kind!=='results';$('tools-title').textContent=kind==='settings'?'회의 설정':'파일·결과';if(!tools.open)tools.showModal();}
$('open-settings').onclick=()=>{if(sidebarMobile.matches)setSidebarCollapsed(true);openTools('settings');};$('open-results').onclick=()=>{if(sidebarMobile.matches)setSidebarCollapsed(true);openTools('results');};$('close-tools').onclick=()=>tools.close();
for(const id of ['open-settings','open-results']){$(id).setAttribute('aria-haspopup','dialog');$(id).setAttribute('aria-controls','room-tools');}
tools.addEventListener('click',e=>{const rect=tools.getBoundingClientRect();if(e.target===tools&&(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom))tools.close();});
$('toggle-progress').onclick=()=>{const open=$('progress-detail').hidden;$('progress-detail').hidden=!open;$('toggle-progress').setAttribute('aria-expanded',String(open));$('toggle-progress').textContent=open?'접기':'상세 보기';};
function jumpLatest(){unreadReplies=0;$('new-replies').hidden=true;const log=$('log'),target=[...log.querySelectorAll('.bubble[data-speaker]')].findLast(e=>e.dataset.speaker!=='사용자');log.scrollTo({top:target?target.getBoundingClientRect().top-log.getBoundingClientRect().top+log.scrollTop-20:log.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});}
$('jump-latest').onclick=jumpLatest;$('new-replies').onclick=jumpLatest;$('jump-start').onclick=()=>$('log').scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
$('log').addEventListener('scroll',()=>{if($('log').scrollHeight-$('log').clientHeight-$('log').scrollTop<100){unreadReplies=0;$('new-replies').hidden=true;}},{passive:true});
function resizeMessage(){
  $('message').style.height='auto';$('message').style.height=Math.min(180,$('message').scrollHeight)+'px';
}
function updateComposerButton(){
  $('open-composer').textContent=$('message').value.trim()?'작성 중인 의견 열기':'의견 쓰기';
}
function setComposerOpen(open,{restoreFocus=true}={}){
  const log=$('log'),top=log.scrollTop,wasOpen=!$('composer-panel').hidden;
  $('composer-panel').hidden=!open;$('open-composer').hidden=open;$('open-composer').setAttribute('aria-expanded',String(open));
  updateComposerButton();
  if(open){resizeMessage();$('message').focus({preventScroll:true});}
  else if(wasOpen&&restoreFocus&&$('composer-panel').contains(document.activeElement))$('open-composer').focus({preventScroll:true});
  log.scrollTop=top;
}
$('open-composer').onclick=()=>setComposerOpen(true);
$('close-composer').onclick=()=>setComposerOpen(false);
$('composer-panel').addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();setComposerOpen(false);}});
$('message').addEventListener('input',()=>{resizeMessage();updateComposerButton();});
$('message').addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!running){e.preventDefault();$('composer').requestSubmit();}});
const sidebarMobile=matchMedia('(max-width:760px)');
let sidebarDesktopCollapsed=false;
try{sidebarDesktopCollapsed=localStorage.getItem('ideas-sidebar-collapsed')==='true';}catch{}
function setSidebarCollapsed(collapsed,{remember=false,restoreFocus=true}={}){
  const content=$('room-sidebar-content'),hadFocus=content.contains(document.activeElement);
  $('room-view').querySelector('.layout').dataset.sidebarCollapsed=String(collapsed);
  content.hidden=collapsed;
  const toggle=$('toggle-room-sidebar');toggle.textContent=collapsed?'›':'‹';toggle.setAttribute('aria-expanded',String(!collapsed));toggle.setAttribute('aria-label',collapsed?'프로젝트 패널 열기':'프로젝트 패널 접기');
  if(collapsed&&hadFocus&&restoreFocus)toggle.focus({preventScroll:true});
  if(remember&&!sidebarMobile.matches){sidebarDesktopCollapsed=collapsed;try{localStorage.setItem('ideas-sidebar-collapsed',String(collapsed));}catch{}}
}
$('toggle-room-sidebar').onclick=()=>setSidebarCollapsed(!$('room-sidebar-content').hidden,{remember:true});
$('room-sidebar').addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();setSidebarCollapsed(true,{remember:true});}});
$('log').addEventListener('click',()=>{if(sidebarMobile.matches&&!$('room-sidebar-content').hidden)setSidebarCollapsed(true,{restoreFocus:false});});
sidebarMobile.addEventListener('change',()=>setSidebarCollapsed(sidebarMobile.matches||sidebarDesktopCollapsed,{restoreFocus:false}));
setSidebarCollapsed(sidebarMobile.matches||sidebarDesktopCollapsed,{restoreFocus:false});
const workspaceResize=new ResizeObserver(entries=>{for(const entry of entries)document.documentElement.style.setProperty(entry.target.classList.contains('appbar')?'--appbar-height':'--composer-height',entry.target.getBoundingClientRect().height+'px');});workspaceResize.observe(document.querySelector('.appbar'));workspaceResize.observe(document.querySelector('footer'));
try{await initializeRooms();}catch(error){if(!localServer){showLogin();$('login-status').textContent=error.message;}else{$('dashboard-status').textContent=error.message;$('worker-state').textContent='연결 확인 필요';}}

$('team-execution').addEventListener('change',updateWriter);

let claudeAuthTimer=null,claudeAuthState=null,claudeAuthBusy=false;
const authPending=()=>['starting','waiting','verifying'].includes(claudeAuthState?.attempt?.status);
function renderClaudeAuth(data){
  claudeAuthState=data;const attempt=data.attempt;
  $('claude-auth-status').textContent=data.ready?'Claude 구독 로그인 확인 · 연결됐습니다.':attempt?.message||data.message||'Claude 로그인이 필요합니다.';
  const date=data.loginExpiresAt&&new Date(data.loginExpiresAt);
  $('claude-auth-expiry').textContent=date&&!Number.isNaN(date.getTime())?'CLI가 보고한 로그인 만료 예상: '+date.toLocaleString('ko-KR'):'로그인 만료일 미확인 · 현재 CLI가 만료 예정일을 제공하지 않습니다. 계속 사용해도 로그인이 영구 유지되지는 않습니다.';
  $('claude-auth-start').hidden=data.ready||authPending();$('claude-auth-cancel').hidden=!authPending();
  $('claude-auth-code-form').hidden=attempt?.status!=='waiting';
  const link=$('claude-auth-link');link.hidden=true;link.removeAttribute('href');
  if(attempt?.loginUrl){try{const url=new URL(attempt.loginUrl);if(url.protocol==='https:'&&['claude.com','claude.ai'].includes(url.hostname)&&!url.username&&!url.password){link.href=url.href;link.hidden=false;}}catch{}}
  if(!authPending())$('claude-auth-code').value='';
}
function scheduleClaudeAuth(){clearTimeout(claudeAuthTimer);if($('claude-login-dialog').open&&authPending())claudeAuthTimer=setTimeout(()=>{if(!document.hidden)void checkClaudeAuth();else scheduleClaudeAuth();},4000);}
async function checkClaudeAuth(){
  if(claudeAuthBusy)return;claudeAuthBusy=true;$('claude-auth-check').disabled=true;
  try{const response=await api('/api/claude-login');const data=await response.json();if(!response.ok)throw new Error(data.error||'맥 로그인 상태를 확인하지 못했습니다.');const wasPending=authPending();renderClaudeAuth(data);if(data.ready&&wasPending)await refresh(true);}
  catch(error){clearTimeout(claudeAuthTimer);$('claude-auth-status').textContent=error.message;claudeAuthState=null;}
  finally{claudeAuthBusy=false;$('claude-auth-check').disabled=false;scheduleClaudeAuth();}
}
async function claudeAuthAction(action,body={}){
  if(claudeAuthBusy)return;claudeAuthBusy=true;clearTimeout(claudeAuthTimer);
  for(const id of ['claude-auth-start','claude-auth-submit','claude-auth-cancel','claude-auth-check'])$(id).disabled=true;
  try{const response=await api('/api/claude-login/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw new Error(data.error||'Claude 연결 요청을 완료하지 못했습니다.');
    if(action==='start')renderClaudeAuth(data);else renderClaudeAuth({...claudeAuthState,...data});if(data.ready)await refresh(true);
  }catch(error){$('claude-auth-status').textContent=error.message;}
  finally{claudeAuthBusy=false;for(const id of ['claude-auth-start','claude-auth-submit','claude-auth-cancel','claude-auth-check'])$(id).disabled=false;scheduleClaudeAuth();}
}
$('claude-reconnect').onclick=()=>{$('claude-login-dialog').showModal();void checkClaudeAuth();};
$('claude-login-close').onclick=()=>{$('claude-login-dialog').close();};
$('claude-login-dialog').addEventListener('close',()=>{clearTimeout(claudeAuthTimer);$('claude-auth-code').value='';});
$('claude-auth-start').onclick=()=>void claudeAuthAction('start');
$('claude-auth-check').onclick=()=>void checkClaudeAuth();
$('claude-auth-cancel').onclick=()=>void claudeAuthAction('cancel',{id:claudeAuthState?.attempt?.id});
$('claude-auth-code-form').onsubmit=event=>{event.preventDefault();const code=$('claude-auth-code').value.trim();$('claude-auth-code').value='';void claudeAuthAction('code',{id:claudeAuthState?.attempt?.id,code});};
