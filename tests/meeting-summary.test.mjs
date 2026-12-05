import test from 'node:test';
import assert from 'node:assert/strict';
import {runMeeting} from '../room.mjs';
import {meetingSummary,normalizeClosingNotes,unpackClosingAnswer} from '../meeting-summary.mjs';

const request={mode:'subscription',workflow:'discuss',participants:['gpt','claude'],review:true,history:[{speaker:'사용자',text:'카메라와 센서 중 무엇으로 시작할까?'}]};
const notes={answers:['카메라로 2인 시제품을 먼저 검증하는 것을 추천합니다.'],decisions:['앉아서 할지 서서 할지 선택해 주세요. 추천은 앉아서 시작하기입니다.'],questions:['촬영 공간의 폭이 몇 m인가요? 카메라에 두 명이 들어오는지 확인하는 데 필요합니다.']};
test('회의 정리는 기존 호출에 포함된 결과를 사용하고 done 전에 한 번만 보냄',async()=>{
  let calls=0;const events=[];
  await runMeeting(request,e=>events.push(e),{invokeLocal:async(id,p,o)=>{calls++;const closing=!!o.outputSchema;if(closing){assert.match(p.user,/closingNotes/);assert.ok(o.outputSchema.properties.closingNotes);}
    return {provider:id,speaker:id==='gpt'?'GPT':'Claude',text:closing?JSON.stringify({message:'상대의 제안을 검토했습니다.',closingNotes:notes}):'독립 제안'};
  }});
  assert.equal(calls,4);assert.equal(events.filter(e=>e.type==='summary').length,1);assert.equal(events.at(-2).type,'summary');assert.equal(events.at(-1).type,'done');
  const summary=events.at(-2);for(const text of [...notes.answers,...notes.decisions,...notes.questions])assert.ok(summary.text.includes(text));
  assert.equal(events.filter(e=>e.type==='answer').length,4);assert.equal(events.findLast(e=>e.type==='answer').text,'상대의 제안을 검토했습니다.');
});
test('질문이 없다고 보고한 경우와 정리 자체를 받지 못한 경우를 구분함',()=>{
  const base={type:'answer',speaker:'GPT',text:'추천 답변'};
  const complete=meetingSummary(request,[{...base,closingNotes:{answers:['추천'],decisions:[],questions:[]}}]);assert.match(complete.text,/현재 보고된 추가 질문 없음/);
  const missing=meetingSummary(request,[base]);assert.match(missing.text,/종합 요약 미수신/);assert.match(missing.text,/마지막 정리 항목을 받지 못했습니다/);assert.ok(!missing.text.includes('현재 보고된 결정 사항 없음'));
});
test('필수 대기 질문·실패·예산 도달을 완료로 위장하지 않고 마지막에 남김',()=>{
  const answer={type:'answer',speaker:'Claude',text:'부분 구현',closingNotes:{answers:['초안 준비'],decisions:[],questions:[]}};
  const waiting=meetingSummary(request,[answer,{type:'goal',final:true,status:'need_user',userQuestions:['공간의 폭은 얼마인가요?']}]);assert.match(waiting.text,/사용자 답변 대기/);assert.match(waiting.text,/공간의 폭/);
  const budget=meetingSummary(request,[answer,{type:'goal',final:true,status:'budget_exhausted'}]);assert.match(budget.text,/실행 예산 도달/);
  const failed=meetingSummary(request,[answer,{type:'error',text:'시간 초과'}],{error:new Error('중단')});assert.equal(failed.status,'failed');assert.match(failed.text,/수신한 답변 기준/);
});
test('정리 메타데이터가 잘못돼도 정상 답변을 잃지 않고 크기와 중복을 제한함',()=>{
  assert.equal(normalizeClosingNotes({answers:'bad'}),null);
  const data=normalizeClosingNotes({answers:Array(8).fill('x'.repeat(1000)),decisions:[],questions:[]});assert.equal(data.answers.length,1);assert.equal(data.answers[0].length,400);
  const raw={text:'일반 답변'};assert.equal(unpackClosingAnswer(raw),raw);
  assert.equal(unpackClosingAnswer({text:JSON.stringify({message:'정상 답변',closingNotes:{answers:'bad'}})}).text,'정상 답변');
});
test('중도 호출 실패와 사용자 취소에도 정리가 중복되지 않으며 추가 모델 호출이 없음',async()=>{
  let calls=0;const events=[];await runMeeting({...request,review:false},e=>events.push(e),{invokeLocal:async id=>{calls++;if(id==='claude')throw new Error('호출 실패');return {provider:id,speaker:'GPT',text:JSON.stringify({message:'부분 답변',closingNotes:notes})};}});
  assert.equal(calls,2);assert.equal(events.filter(e=>e.type==='summary').length,1);assert.match(events.find(e=>e.type==='summary').text,/일부 호출이 실패/);
  const controller=new AbortController();controller.abort();const stopped=[];
  await assert.rejects(runMeeting(request,e=>stopped.push(e),{signal:controller.signal,invokeLocal:()=>assert.fail('취소 뒤 호출 금지')}));
  assert.equal(stopped.filter(e=>e.type==='summary').length,1);assert.equal(stopped.find(e=>e.type==='summary').status,'cancelled');
});
