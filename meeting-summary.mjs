const keys=['answers','decisions','questions'];
export const closingNotesSchema={type:'object',additionalProperties:false,required:keys,properties:Object.fromEntries(keys.map(k=>[k,{type:'array',items:{type:'string'},maxItems:6}]))};
export const closingAnswerSchema={type:'object',additionalProperties:false,required:['message','closingNotes'],properties:{message:{type:'string'},closingNotes:closingNotesSchema}};
export function closingInstructions(){return `
회의 마지막 정리 규칙
- 실행기가 JSON 형식과 closingNotes를 요청한 응답에서는 closingNotes에 지금까지 사용자 질문별 핵심 답변(answers), 실제로 사용자가 결정해야 하는 사항(decisions), 필요한 추가 정보와 구체적인 질문(questions)을 짧은 한국어 문장 배열로 정리하세요. 설명 없는 약어를 쓰지 말고 상대와의 이견·미확인 사실을 보존하세요.
- 자유 텍스트 응답에서는 JSON을 임의로 만들지 마세요. 구조화된 정리가 요청된 기존 호출에서만 위 필드를 함께 작성하세요.
- decisions에는 선택지와 추천·이유를 가능하면 함께 쓰세요. questions에는 무엇이 왜 필요한지 적으세요. 이미 답한 질문을 다시 묻거나 불필요한 승인을 만들지 마세요. 명확히 없는 항목만 빈 배열로 두세요.
- 이 정리를 위해 가능한 작업을 일찍 종료하거나 사용자 대기 상태를 임의로 만들지 마세요. 실행기가 회의 종료 시 마지막 정리를 모아 표시합니다. 파일 내용을 closingNotes에 복사하지 마세요.
`;}
export function normalizeClosingNotes(value){
  if(!value||keys.some(k=>!Array.isArray(value[k])||value[k].some(s=>typeof s!=='string')))return null;
  return Object.fromEntries(keys.map(k=>[k,[...new Set(value[k].map(s=>s.trim()).filter(Boolean))].slice(0,4).map(s=>s.slice(0,400))]));
}
export function notesFromText(text){try{return normalizeClosingNotes(JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'' )).closingNotes);}catch{return null;}}
export function unpackClosingAnswer(answer){
  try{const data=JSON.parse(answer.text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));if(typeof data.message==='string'&&data.message.trim())return {...answer,text:data.message,closingNotes:normalizeClosingNotes(data.closingNotes)};}catch{}
  return answer;
}
const statusLabels={complete:'완료',need_user:'사용자 답변 대기',field_pending:'현장 검증 대기',blocked:'진행 장애',failed:'실행 실패',cancelled:'사용자 중단',budget_exhausted:'실행 예산 도달',stalled:'진전 없이 반복'};
export function meetingSummary(request,events,{error,cancelled=false}={}){
  const answers=events.filter(e=>e.type==='answer'),final=events.findLast(e=>e.type==='goal'&&e.final);
  const status=cancelled?'cancelled':error?(error.name==='AbortError'?'cancelled':'failed'):final?.status|| (answers.length?'finished':'failed');
  const latest=answers.findLast(e=>normalizeClosingNotes(e.closingNotes));
  const notes=latest?normalizeClosingNotes(latest.closingNotes):null;
  const excerpt=answers.slice(-2).map(e=>`${e.speaker}: ${String(e.text||'').split(/\n\n/)[0].slice(0,550)}`).filter(Boolean);
  const lines=(items,empty)=>items.length?items.map(s=>'- '+s).join('\n'):empty;
  const questions=[...new Set([...(notes?.questions||[]),...(final?.userQuestions||[]).filter(s=>typeof s==='string'&&s.trim())])];
  const fallback='마지막 정리 항목을 받지 못했습니다. 위 답변의 미해결 사항을 확인해 주세요.';
  const demo=request.mode==='demo';
  const intro=demo?'데모 실행입니다. 실제 AI의 검토·합의 결과가 아닙니다.':statusLabels[status]||'이번 대화가 끝났습니다.';
  const caveat=events.some(e=>e.type==='error')||error?'\n일부 호출이 실패했거나 중단됐습니다. 아래는 수신한 답변 기준이며 검증 완료를 뜻하지 않습니다.':'';
  const text=`회의 정리\n${intro}${caveat}\n\n### 질문에 대한 답변 요약\n${demo?'실제 AI 답변 없음.':notes?.answers.length?lines(notes.answers,''):excerpt.length?'마지막 답변 발췌 (종합 요약 미수신):\n'+lines(excerpt,''):'받은 답변이 없어 아직 정리할 수 없습니다.'}\n\n### 내가 결정할 사항\n${demo?'실제 검토 전입니다.':notes?lines(notes.decisions,'현재 보고된 결정 사항 없음.'):fallback}\n\n### 필요한 추가 정보·질문\n${demo?'실제 검토 전입니다.':lines(questions,notes?'현재 보고된 추가 질문 없음.':fallback)}${latest&&!demo?`\n\n정리 기준: ${latest.speaker}의 마지막 정리. 이견과 미확인 사항은 위 대화도 함께 확인하세요.`:''}`;
  return {type:'summary',speaker:'실행기',phase:'summary',text,status,closingNotes:notes,userQuestions:questions};
}
