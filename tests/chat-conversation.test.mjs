import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path';
import {runMeeting} from '../room.mjs';import {parseChatAnswer} from '../chat-conversation.mjs';import {readDeliverable} from '../deliverables.mjs';import {createServer} from '../server.mjs';
const request={participants:['gpt','claude'],mode:'subscription',workflow:'discuss',review:true,history:[{speaker:'사용자',text:'흔하지 않은 아이디어 5개를 표로 비교하고 기획서로 만들어줘'}]};
const final={message:'요청한 다섯 아이디어를 비교한 최종 답변',requirements:['아이디어 다섯 개','표 비교','기획서'],closingNotes:{answers:['다섯 개 비교 완료'],decisions:[],questions:[]},documents:[{path:'기획서.md',content:'# 기획서\n\n실제 문서 본문입니다.'}]};
test('실제 두 참가자의 독립 제안·검토 뒤 GPT가 요청에 직접 답하며 최종 초록 카드 하나와 문서를 생성함',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'ideas-chat-final-'));const calls=[],events=[];
 try{await runMeeting(request,e=>events.push(e),{chatRoom:true,deliverableDir:root,invokeLocal:async(id,prompt,options)=>{
 const phase=options.outputSchema?'final':prompt.user.includes('현재 단계 지시:\n실제로 받은')?'review':'proposal';calls.push({id,phase});
 assert.ok(prompt.user.includes(request.history.at(-1).text));
 if(phase==='proposal')assert.ok(!prompt.user.includes('새 제안 내용'));
 if(phase==='review')assert.match(prompt.user,/GPT 새 제안 내용/);
 if(phase==='final'){assert.equal(id,'gpt');assert.equal(calls.filter(c=>c.phase==='review').length,2);assert.match(prompt.user,/Claude 검토 내용/);return {provider:id,speaker:'GPT',model:'test-gpt',text:JSON.stringify(final)};}
 return {provider:id,speaker:id==='gpt'?'GPT':'Claude',text:(id==='gpt'?'GPT':'Claude')+(phase==='proposal'?' 새 제안 내용':' 검토 내용')};
 }});
 assert.equal(calls.length,5);assert.equal(events.filter(e=>e.type==='answer').length,4);assert.ok(events.filter(e=>e.type==='answer').every(e=>e.discussion));
 const summaries=events.filter(e=>e.type==='summary');assert.equal(summaries.length,1);const s=summaries[0];assert.equal(s.speaker,'실행기');assert.equal(s.generatedBy,'GPT');assert.match(s.text,/다섯 아이디어/);assert.deepEqual(s.requirements,final.requirements);assert.equal(s.attachments[0].path,'기획서.md');assert.equal(events.at(-1).type,'done');
 const doc=events.find(e=>e.type==='deliverable');assert.equal(await readDeliverable(root,doc.id,'final','기획서.md'),final.documents[0].content);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('GPT 종합 실패는 최종 답변인 척하지 않고 토론과 실패 정리를 남김',async()=>{
 const events=[];await assert.rejects(runMeeting(request,e=>events.push(e),{chatRoom:true,invokeLocal:async(id,p,o)=>{if(o.outputSchema)throw new Error('failed');return {provider:id,speaker:id==='gpt'?'GPT':'Claude',text:'보존할 토론'};}}),/최종 답변/);
 assert.equal(events.filter(e=>e.type==='answer').length,4);assert.equal(events.filter(e=>e.type==='summary').length,1);assert.ok(!events.some(e=>e.phase==='chat-final'&&e.type==='summary'));assert.ok(!events.some(e=>e.type==='done'));
});
test('단일 참가자·문서 경로 탈출·지원하지 않는 형식·과대 문서를 거절함',async()=>{
 await assert.rejects(runMeeting({...request,participants:['claude']},()=>{},{chatRoom:true}),/GPT와 Claude/);
 for(const file of [{path:'../escape.md',content:'x'},{path:'문서.pdf',content:'x'},{path:'a.md',content:'x'.repeat(16001)}])assert.throws(()=>parseChatAnswer(JSON.stringify({...final,documents:[file]})));
});
test('대화방 HTTP 문서는 인증된 기존 결과 경로로 방별 격리되고 전체 기록에 최종 답변을 보존함',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'ideas-chat-http-'));const server=createServer({projectRoot:root,roomHome:root,env:{},status:async()=>[{id:'gpt',ready:true},{id:'claude',ready:true}],invokeLocal:async(id,p,o)=>({provider:id,speaker:id==='gpt'?'GPT':'Claude',text:o.outputSchema?JSON.stringify(final):'실제 검증용 모의 토론'})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;const post=(route,body)=>fetch(base+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{const {room}=await(await post('/api/rooms',{kind:'chat',name:'문서 대화 검증'})).json();const r=await post('/api/meeting',{...request,roomId:room.id});assert.equal(r.status,200);const events=(await r.text()).trim().split('\n').map(JSON.parse),s=events.find(e=>e.type==='summary');assert.equal(s.phase,'chat-final');
 const url=s.attachments[0].url+'&roomId='+room.id;assert.equal(await(await fetch(base+url)).text(),final.documents[0].content);assert.equal((await fetch(base+s.attachments[0].url+'&roomId=platform')).status,404);
 const saved=(await(await fetch(base+'/api/session?roomId='+room.id)).json()).messages;assert.equal(saved.at(-1).phase,'chat-final');assert.equal(saved.at(-1).attachments.length,1);
 }finally{await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true});}
});
