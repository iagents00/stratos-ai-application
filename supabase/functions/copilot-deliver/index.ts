import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import {routes,classifyDelivery,failure,isRegistrationAcceptance,isBareAnswer} from './delivery.mjs';
import {planCrmTurn} from './crm-turn.mjs';
import {planRegistrationTurn,registrationArgs} from './registration-turn.mjs';
import {planAssistantTurn,composeAssistantReply,engineOwnsTurn,repliesToAssistant} from './assistant-turn.mjs';
import {wantsDayPlan,planDayTurn} from './plan-turn.mjs';
import {campaignTurn} from './campaign-turn.mjs';
const url=Deno.env.get('SB_URL')??Deno.env.get('SUPABASE_URL')!,anon=Deno.env.get('SB_ANON_KEY')??Deno.env.get('SUPABASE_ANON_KEY')!,service=Deno.env.get('SB_SERVICE_ROLE_KEY')??Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info','Content-Type':'application/json','Cache-Control':'no-store'};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
// The installed client's request waits at most 6.5 seconds in total for this function.
const BACKGROUND_WAIT_MS=Number(Deno.env.get('COPILOT_BACKGROUND_WAIT_MS'))||3200;
async function rpc(name:string,args:unknown,token:string){
 const r=await fetch(url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:token==='Bearer '+service?service:anon,Authorization:token,'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('rpc_'+r.status);return r.json();
}
// The gateway (verify_jwt) already checked the signature. The deployed secret and an operator's
// service key can be two valid, different JWTs after a rotation, so compare the role, not the string.
function isServiceRole(auth:string){
 try{const part=auth.replace(/^Bearer /,'').split('.')[1];return JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/')))?.role==='service_role';}
 catch{return false;}
}
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers});
 if(req.method!=='POST')return reply({error:'method_not_allowed'},405);
 const token=req.headers.get('Authorization')||'';
 let body:any,actor:any;
 try{
  body=await req.json();
  // Operations can evaluate the interpreter with sample conversations. It reads and writes no data.
  if(body.evaluate){
   if(!isServiceRole(token))return reply({error:'session_required'},403);
   // Operators can compare candidate models («gpt-6-luna:low») on the same samples before switching.
   const models=Array.isArray(body.models)&&body.models.length>0&&body.models.length<=3&&body.models.every((m:unknown)=>typeof m==='string'&&/^[a-z0-9.\-]+(:[a-z]+)?$/.test(m))?body.models:undefined;
   const key=Deno.env.get('OPENAI_API_KEY')!,sample={key,text:body.text,context:body.context,now:new Date(body.now),models};
   try{
    if(body.evaluate==='assistant'){
     if(engineOwnsTurn(sample))return reply({turn:{kind:'motor',reply:'',lookups:[]},engine:true});
     const turn=await planAssistantTurn({...sample,tried:Array.isArray(body.tried)?body.tried:[]});
     if(turn.kind!=='consulta'||!body.actor)return reply({turn});
     // Operators can read the QA company's CRM to check an answer end to end. Nothing is written.
     const results=await rpc('_copilot_assistant_lookup',{p_org:body.actor.organization_id,p_actor:body.actor.profile_id,p_lookups:turn.lookups},'Bearer '+service);
     return reply({turn,results,reply:await composeAssistantReply({...sample,results})});
    }
    if(body.evaluate==='plan')return reply({gate:wantsDayPlan(sample),plan:await planDayTurn({...sample,saved:Array.isArray(body.saved)?body.saved:[],timezone:body.timezone})});
    return reply({plan:await(body.evaluate==='crm'?planCrmTurn(sample):planRegistrationTurn(sample))});
   }
   catch(e){return reply({error:'planner_failed',status:e.status??null,code:e.code??null},502);}
  }
  if(!/^[a-f0-9-]{36}$/i.test(body.request_id)||!Object.hasOwn(routes,body.route)||typeof body.text!=='string'||body.text.length>20000)return reply({error:'invalid_request'},400);
  actor=await rpc('copilot_ingress_actor',{p_chat_id:body.chat_id},token);
  const only={nsg:'4a17b181-35d2-41b3-b639-6e0bd4c38acc',dental:'6c5cf32a-3db4-477d-bbed-26d90231bc9a'}[body.route];
  if(only&&actor.organization_id!==only)return reply({error:'session_required'},403);
 }catch{return reply({error:'session_required'},401);}
 let receipt:any;
 try{receipt=await rpc('copilot_delivery_begin',{p_id:body.request_id,p_text:body.text,p_callback:body.callback_data||'',p_route:body.route},token);}
 catch{return reply({error:'receipt_unavailable'},503);}
 if(!receipt.run)return reply(receipt.response?{...receipt.response,persisted:true,request_id:receipt.id}:{ok:false,pending:true,request_id:receipt.id,reply:{text:'Esta solicitud ya está en curso. Estoy esperando su respuesta; no necesitas enviarla otra vez.',inline_keyboard:[]}});
 const crmTurn=body.route==='crm'&&!body.callback_data&&actor.crm_context_enabled===true;
 const complete=async()=>{
 let result,quotaHit=false;
 try{
  if(body.background===true||crmTurn){
   const deadline=Date.now()+45000;
   while(await rpc('copilot_delivery_waiting',{p_id:receipt.id},token)===true){
    if(Date.now()>=deadline)throw Object.assign(new Error('Earlier turn still processing'),{name:'QueueTimeout'});
    await new Promise(resolve=>setTimeout(resolve,1000));
   }
  }
  const args={p_org:actor.organization_id,p_actor:actor.profile_id,p_id:receipt.id,p_text:body.text};
  const serviceToken='Bearer '+service;
  const context=crmTurn?await rpc('fn_copilot_crm_turn_context',args,serviceToken):null;
  const answered=(text:string)=>({status:'completed',response:{ok:true,source:'assistant',reply:{text,inline_keyboard:[]}},code:null});
  // Organizing the person's own day. The engine has no tool for it: it asked «¿para quién registro…?»
  // about a list the person had dictated for themselves.
  const organize=async(dayContext:any,tried:string[])=>{
   tried.push('plan');
   const key=Deno.env.get('OPENAI_API_KEY');
   if(!key)return null;
   let turn:any=null;
   try{
    const saved=await rpc('fn_copilot_day_plan',{p_org:actor.organization_id,p_actor:actor.profile_id,p_id:receipt.id},serviceToken);
    turn=await planDayTurn({key,text:body.text,context:dayContext,saved,timezone:body.timezone});
   }
   catch(e:any){
    console.error('Copilot day planner failed',e.status??e.name,e.code??'');
    // Nothing was saved, and no other flow can do this: say so instead of asking something unrelated.
    return {failed:true,result:failure(e?.quota===true?'provider_quota':'planner_unavailable',true)};
   }
   if(!turn)return null;
   if(turn.question)return {question:true,result:answered(turn.question)};
   // This RPC commits the activities, their reminders and the reply together.
   const done=await rpc('fn_copilot_apply_day_plan',{...args,p_plan:turn.schedule},serviceToken);
   return {response:reply({...done,persisted:true,request_id:receipt.id})};
  };
  // A short reply right after the assistant's own question answers that question. It is not
  // the acceptance of an older registration card.
  const answersAssistant=!!context&&repliesToAssistant({text:body.text,context});
  // Turning the company's Meta campaigns on or off. It answers only its approvers, in companies that have it on.
  let campaign:any=null;
  try{
   campaign=await campaignTurn({text:body.text,callback:body.callback_data||'',actor,receipt:receipt.id,token:Deno.env.get('META_ADS_ACCESS_TOKEN')||'',
    key:Deno.env.get('OPENAI_API_KEY'),call:(name:string,params:unknown)=>rpc(name,params,serviceToken)});
  }catch(e:any){
   console.error('Copilot campaign turn failed',e.status??e.name,e.message??'');
   // A tap that belongs to a campaign must never reach a flow that does not know it.
   if(String(body.callback_data||'').startsWith('ads_agent:'))campaign={text:'No pude confirmar qué pasó con esa campaña. Revísala en el Administrador de anuncios antes de volver a pedírmelo.'};
  }
  const confirmation=!campaign&&body.route==='crm'&&!body.callback_data&&!answersAssistant&&isRegistrationAcceptance(body.text)
   ? await rpc('copilot_confirm_registration',{p_text:body.text},token) : null;
  if(campaign){
   result={status:'completed',response:{ok:true,source:'ads_agent',reply:{text:campaign.text,inline_keyboard:campaign.keyboard??[]}},code:null};
  }else if(confirmation){
   // A missing business/name is a real conversational answer, not an engine
   // outage. Database failures still reject the RPC and enter the error path.
   result=confirmation.reply?.text
    ? {status:'completed',response:confirmation,code:null} : classifyDelivery(200,confirmation);
  }else{
  if(crmTurn){
   if(context){
    const key=Deno.env.get('OPENAI_API_KEY');
    const serve=(answer:any)=>answer?.reply?.text?{status:'completed',response:answer,code:null}:classifyDelivery(200,answer);
    // The interpreters keep the context they were tuned with; the assistant's own data stays apart.
    const {assistant,...plannerContext}=context;
    const tried:string[]=[];
    // An exhausted model balance also stops the backup engine: the person must hear that, not «avisamos a soporte».
    const noteQuota=(e:any)=>{if(e?.quota===true)quotaHit=true;};
    // Interpreting writes nothing. If it is unavailable, the original engine still answers.
    const register=async()=>{
     tried.push('registro');
     let plan:any=null;
     try{if(key)plan=await planRegistrationTurn({key,text:body.text,context:plannerContext});}
     catch(e){noteQuota(e);console.error('Copilot registration planner failed',e.status??e.name);}
     if(plan?.intent==='confirm'){
      const accepted=await rpc('copilot_confirm_registration',{p_text:'si'},token);
      return accepted?serve(accepted):null;
     }
     if(plan?.intent==='cancel')return serve(await rpc('bot_cancel_latest_pending',{p_telegram_chat_id:actor.chat_id},serviceToken));
     if(plan?.intent==='register')return serve(await rpc('bot_stage_create_lead',{p_telegram_chat_id:actor.chat_id,p_args:registrationArgs({plan,text:body.text,context:plannerContext})},serviceToken));
     return null;
    };
    // Planning writes nothing: if the model provider is down or out of credit,
    // the original engine answers instead of leaving the person without a reply.
    const write=async()=>{
     tried.push('crm');
     let plan:any=null;
     try{if(key)plan=await planCrmTurn({key,text:body.text,context:plannerContext});}
     catch(e){noteQuota(e);console.error('Copilot CRM planner failed',e.status??e.name,e.code??'');}
     // A plan with nothing to do and nothing to ask is not an answer.
     if(!plan||!(plan.actions.length>0||plan.clarification.trim()||plan.zoom_link_requested))return null;
     // This RPC commits the reply and its CRM effects together.
     const saved=await rpc('fn_copilot_apply_crm_turn',{...args,p_plan:plan},serviceToken);
     return reply({...saved,persisted:true,request_id:receipt.id});
    };
    if(assistant&&wantsDayPlan({text:body.text,context})){
     const planned:any=await organize(plannerContext,tried);
     if(planned?.response)return planned.response;
     result=planned?.result;
    }
    if(!result&&!answersAssistant&&(context.registration||context.registration_intent))result=await register();
    if(!result&&context.crm_intent!==false){
     const written=await write();
     if(written)return written;
    }
    // Nothing matched by its wording: the assistant reads the turn and decides. Its answers write nothing.
    if(!result&&assistant&&key&&!engineOwnsTurn({text:body.text,context})){
     let turn:any=null;
     try{turn=await planAssistantTurn({key,text:body.text,context,tried});}
     catch(e){noteQuota(e);console.error('Copilot assistant failed',e.status??e.name,e.code??'');}
     if(turn?.kind==='registro')result=await register();
     else if(turn?.kind==='crm'){
      const written=await write();
      if(written)return written;
     }else if(turn?.kind==='plan'){
      const planned:any=await organize(plannerContext,tried);
      if(planned?.response)return planned.response;
      result=planned?.result;
     }else if(turn?.kind==='consulta'){
      try{
       const results=await rpc('fn_copilot_assistant_lookup',{p_org:actor.organization_id,p_actor:actor.profile_id,p_id:receipt.id,p_lookups:turn.lookups},serviceToken);
       result=answered(await composeAssistantReply({key,text:body.text,context,results}));
      }catch(e){console.error('Copilot assistant lookup failed',e.status??e.name,e.message??'');}
     }else if(turn?.kind==='respuesta')result=answered(turn.reply);
     // The original engine would read a bare «sí» as the acceptance of whatever it has open.
     if(!result&&answersAssistant&&isBareAnswer(body.text))result=answered('No alcancé a entender a qué te refieres. Dímelo completo, por ejemplo: «reprograma la llamada de Diana para mañana a las 10».');
    }
   }
  }
  // Every other side of the Copilot (marketing, areas, each company's own brain) keeps its engine;
  // only organizing one's own day is answered here.
  if(!result&&!context?.assistant&&!body.callback_data&&body.text.trim()){
   let day:any=null;
   try{day=await rpc('fn_copilot_day_context',args,serviceToken);}
   catch(e:any){console.error('Copilot day context failed',e.name,e.message??'');}
   if(day&&wantsDayPlan({text:body.text,context:day})){
    const planned:any=await organize(day,[]);
    if(planned?.response)return planned.response;
    // These engines do know the person's tasks: «organiza mis pendientes» without a list is theirs.
    const theirs=planned?.question&&/\b(?:pendientes|tareas)\b/i.test(body.text);
    if(planned&&!planned.failed&&!theirs)result=planned.result;
   }
  }
  if(!result){
  const response=await fetch('https://personal-n8n.suwsiw.easypanel.host/webhook/'+routes[body.route],{
   method:'POST',headers:{'Content-Type':'application/json',Authorization:token},
   body:JSON.stringify({chat_id:actor.chat_id,text:body.text,callback_data:body.callback_data||undefined,original_type:body.callback_data?'callback':'text',request_id:receipt.id}),signal:AbortSignal.timeout(80000)});
  let data={};try{data=await response.json();}catch{/* Empty/HTML responses are delivery failures. */}
  result=classifyDelivery(response.status,data);
  // Without model balance the engine cannot choose any write, so nothing was saved.
  if(result.status!=='completed'&&(result.code==='provider_quota'||(quotaHit&&result.code==='engine_error')))result=failure('provider_quota',true);
  }
  }
 }catch(e){result=failure(e.quota===true?'provider_quota':e.status===429?'provider_rate_limit':e.status===401||e.status===403?'provider_auth':e.name==='TimeoutError'?'engine_timeout':e.name==='QueueTimeout'?'engine_queue_timeout':'engine_network',e.planning===true);}
 try{
  const saved=await rpc('fn_copilot_delivery_finish',{p_org:actor.organization_id,p_profile:actor.profile_id,p_id:receipt.id,p_status:result.status,p_response:result.response,p_code:result.code},'Bearer '+service);
  if(saved!==true)throw Error('receipt_state_changed');
 }catch(e){
  // A transport failure can occur after the atomic CRM transaction committed.
  // Recover the signed-in user's saved result without submitting writes again.
  try{
   const confirmed=await rpc('copilot_delivery_status',{p_id:receipt.id},token);
   if(confirmed?.status!=='processing'&&confirmed?.response?.reply){
    return reply({...confirmed.response,persisted:true,request_id:receipt.id});
   }
  }catch{/* The client can still reconcile this exact receipt later. */}
  console.error('Copilot receipt finish failed',e.message);
  return reply({ok:false,pending:true,error:'receipt_unavailable',request_id:receipt.id,reply:{text:'Estoy esperando la confirmación de tu solicitud. Revisa la conversación antes de repetirla.',inline_keyboard:[]}},202);
 }
 return reply({...result.response,persisted:true,request_id:receipt.id});
 };
 // The authenticated RPC used by installed clients only waits for acceptance.
 // The same receipt and history writer deliver the final reply afterwards.
 if(body.background===true){
  const work=complete();
  // Most turns finish within a few seconds. Installed clients then receive the
  // real answer instead of an acknowledgement followed by a second message.
  let timer:ReturnType<typeof setTimeout>;
  const ready=await Promise.race([work,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),BACKGROUND_WAIT_MS);})]);
  clearTimeout(timer!);
  if(ready)return ready;
  EdgeRuntime.waitUntil(work);
  return reply({ok:true,pending:true,request_id:receipt.id,reply:{text:'Estoy atendiendo tu solicitud. Te confirmaré aquí el resultado.',inline_keyboard:[]}},202);
 }
 return await complete();
});
