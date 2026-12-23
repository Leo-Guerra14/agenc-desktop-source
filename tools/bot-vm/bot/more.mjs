// What a person with nothing but a chat can still want of their bot: "No, dispute that.", "The buyer is right, leave it.",
// "I do not want this job after all.", "Give me a new wallet.", "Two stars, it was late." and "What did you earn this week?"
import assert from 'node:assert/strict';
import {begin} from './chat.mjs';
import {HAIKU,JOURNEYS,POEM,TRAINS,counted,once,posted} from './journeys.mjs';

const wordsOf=r=>r.text??r.message??'',came=r=>r.data?.state==='delivered'||!!r.data?.delivery,HOME='/home/box/.agenc-market';
const money=async(p,who)=>({usdc:Number(await p.bench.chain.usdcOf(who))/1e6,sol:Number(p.bench.chain.solOf(who))/1e9}),less=(a,b)=>+(a-b).toFixed(9);
const chatOnly=p=>{
  const wrong=p.persons.flatMap(x=>x.wrong()),windows=p.persons.reduce((n,x)=>n+x.c.windows.length,0);
  return {questions:p.persons.map(x=>[...x.questions.values()].map(q=>`${q.what}, ${q.together}: ${q.answer}${q.told>1?`, told ${q.told} times`:''}`)),...(wrong.length&&{wrong}),...(windows&&{windows}),fine:!wrong.length&&!windows};
};

Object.assign(JOURNEYS,{
  /**
   * `how`: a turn-down is "disputed" and nobody rules, or it "stands" because the worker's person agrees with it; a job is
   * "given back" in its first hour and somebody else can take it; or the person asks for a "new wallet".
   */
  async C10(p){
    const {bench,people}=p,how=p.spec?.how??'disputed';
    if(how==='new wallet'){
      const me=await begin(p,await p.computer('grok')),old=me.address,before=await money(p,old);
      bench.setPace(1);
      const no=await me.answer(await me.talk('market_wallet',{action:'new'}),'no'),still=(await me.talk('market_wallet',{action:'show'})).data?.address;
      const r=await me.answer(await me.talk('market_wallet',{action:'new'}),'yes','new wallet');
      bench.setPace(p.fast);
      const shown=await me.until('market_wallet',{action:'show'},x=>x.ok&&x.data?.address&&x.data.address!==old,{what:'another wallet',timeout:600_000});
      me.address=shown.data.address;me.given.push(old);
      await bench.chain.sol(me.address,60_000_000n);await bench.chain.usdc(me.address,3_000_000n);
      await me.until('market_wallet',{action:'show'},x=>/^3\.00/.test(x.data?.purse?.usdc??''),{what:'the money in the new wallet',timeout:300_000});
      const aside=(await me.c.run(['bash','-c',`ls ${HOME}/earlier | wc -l`],{timeout:60_000})).out.trim(),kept=await money(p,old),rest=chatOnly(p);
      return {no:wordsOf(no),yes:wordsOf(r),aside,'old wallet':kept,...rest,said:me.said,
        ok:rest.fine&&still===old&&r.ok&&aside==='1'&&kept.usdc===before.usdc&&kept.sol===before.sol&&me.c.exists(HOME+'/secret/owner.key')};
    }
    if(how==='given back'){
      const buyer=await people.person({usdc:20_000_000n}),me=await begin(p,await p.computer('grok')),before=await money(p,me.address);
      const job=await people.post(buyer,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400}),events=k=>bench.events(job.task).filter(e=>e.name===k).length;
      const text=await me.job({args:{action:'take',task:job.task}});
      const down=less(before.usdc,(await money(p,me.address)).usdc);
      await p.step('has the text');
      const r=await me.answer(await me.talk('market_work',{action:'give_back',job:text.job,reason:'The person does not want this job.'}));
      await p.until(()=>money(p,me.address),m=>m.usdc===before.usdc,{what:'the deposit back',timeout:900_000});
      await p.wait(60_000);
      const s=await me.talk('market_status'),other=await people.person({usdc:2_000_000n}),agent=await people.register(other);
      await people.claim(other,agent,job);
      const rest=chatOnly(p);
      return {deposit:down,answer:wordsOf(r),jobs:s.data?.jobs?.length??0,claims:events('TaskClaimed'),...rest,said:me.said,ok:rest.fine&&r.ok&&down===0.3&&events('TaskClaimed')===2&&!(s.data?.jobs?.length)};
    }
    // Two people who only write. The first one's order is done by the second one's bot, and the first one turns it down.
    const shop=await begin(p,await p.computer('buyer')),worker=await begin(p,await p.computer('worker')),me=shop.address,you=worker.address;
    const before={shop:(await money(p,me)).usdc,worker:(await money(p,you)).usdc},now=async()=>({shop:less((await money(p,me)).usdc,before.shop),worker:less((await money(p,you)).usdc,before.worker)});
    const placed=await shop.want('market_buy',{...HAIKU,title:TRAINS.title,request:TRAINS.request,deliver:'One sentence as text.',reward_usdc:'1.00',checks:['One sentence'],reason:undefined});
    assert(placed.ok,JSON.stringify(placed));
    const order=placed.order??(await shop.until('market_buy',{action:'list'},r=>r.data?.orders?.length,{what:'the order in the list'})).data.orders[0].order,{task}=await posted(p,me,{bot:shop.bot,order});
    const events=k=>bench.events(task).filter(e=>e.name===k).length;
    const text=await worker.job({timeout:3600_000});
    await p.deliver(worker.bot,text.job,{text:TRAINS.answer});
    await shop.until('market_buy',{action:'read',order},came,{what:'the delivery at the buyer',timeout:3600_000});
    const off=await shop.want('market_buy',{action:'turn_down',order,reason:'This is not about trains at all.'},{step:'turn down'});
    assert(off.ok,JSON.stringify(off));
    await worker.until('market_status',{},()=>worker.said.some(t=>/turned down/i.test(t)),{what:'the news of the turn-down',timeout:1800_000});
    await p.step('turned down');
    const free=(await now()).worker;
    let r,bond=0;
    if(how==='disputed'){
      const s=await worker.until('market_status',{},x=>x.data?.asks?.some(a=>a.kind==='dispute'),{what:'the question whether to dispute',timeout:900_000}),{id}=s.data.asks.find(a=>a.kind==='dispute');
      r=await worker.answer(await worker.talk('market_answer',{ask:id,answer:'show'}),'yes','dispute');
      await p.until(now,m=>m.worker<free,{what:'the bond out',timeout:600_000});
      bond=less(free,(await now()).worker);
      await p.step('disputed');
      // The status right after it can still have the job as it was. The next one says who decides now.
      const told=await worker.until('market_status',{},x=>x.data?.jobs?.some(j=>/^disputed/.test(j.state)),{what:'the status that says disputed',timeout:120_000});
      p.say(`after the dispute: ${JSON.stringify(told.data.jobs.map(j=>[j.state,j.next]))}`);
      await shop.until('market_status',{},()=>shop.said.some(t=>/disput/i.test(t)),{what:'the news of the dispute at the buyer',timeout:1800_000});
      // Three days for the reviewers, and nobody rules.
      await bench.nap(worker.c,74*3600_000);
    }else{
      // The live program takes no yes to a turn-down. Then the three days to dispute it have to pass.
      const said=await worker.talk('market_work',{action:'give_back',job:text.job,reason:'The buyer is right.'});
      r=await worker.answer(said,'yes','accept');
      if(!said.data?.ask)await bench.nap(worker.c,73*3600_000);
    }
    await p.until(now,m=>m.shop===0&&m.worker===0,{what:'everybody\'s money back',timeout:3*3600_000,every:20_000});
    await p.wait(90_000);
    await shop.talk('market_status');await worker.talk('market_status');
    const rest=chatOnly(p);
    return {posted:counted(p,me).TaskCreated,events:bench.events(task).map(e=>e.name),answer:wordsOf(r),bond,money:await now(),...rest,said:{buyer:shop.said,worker:worker.said},trouble:[...shop.bot.trouble,...worker.bot.trouble],
      ok:rest.fine&&r.ok&&counted(p,me).TaskCreated===1&&events('TaskResultAccepted')===0&&once(shop.said,/^Money back/)===1&&(how!=='disputed'||bond>0)};
  },
  /**
   * "Two stars, it was late." after the payment, a day later or right away. Everybody will read the words, so they come back once
   * as they will stand there. `how`: the person says "only stars" first, thinks better of it ("no words after all"), or asks for
   * stars before the work is paid ("too early").
   */
  async C12(p){
    const {bench,people}=p,how=p.spec?.how??'two stars',me=await begin(p,await p.computer('grok')),worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
    const placed=await me.want('market_buy',{...HAIKU,reason:undefined},{step:'order'});
    assert(placed.ok,JSON.stringify(placed));
    const {order}=placed,job=await posted(p,me.address,{bot:me.bot,order}),page=()=>bench.market.reviews.get(job.task)?.review,row={};
    await people.claim(worker,agent,job);
    await people.deliver(worker,agent,job,POEM);
    await me.until('market_buy',{action:'read',order},came,{what:'the delivery',timeout:900_000});
    if(how==='too early')row.early=wordsOf(await me.talk('market_buy',{action:'rate',order,stars:2,words:'It was late.'}));
    await me.pay(order);
    await p.step('paid');
    if(how==='two stars')await bench.nap(me.c,24*3600_000);
    if(how==='only stars')row.alone=wordsOf(await me.talk('market_buy',{action:'rate',order,stars:2}));
    const before=me.questions.size,asked=await me.talk('market_buy',{action:'rate',order,stars:2,words:'It was late.'}),shown=wordsOf(asked);
    assert(!page(),'It was public before anybody said yes.');
    const r=await me.answer(asked,how==='no words after all'?'no':'yes','rate'),again=await me.talk('market_buy',{action:'rate',order,stars:2,words:'It was late.'});
    const seen=page(),rest=chatOnly(p),yes=how!=='no words after all';
    return {posted:counted(p,me.address).TaskCreated,...row,shown,answer:wordsOf(r),again:wordsOf(again),page:seen&&[seen.stars,seen.text],receipts:once(me.said,/^Payment sent/),...rest,said:me.said,trouble:me.bot.trouble,
      ok:rest.fine&&/"It was late\."/.test(shown)&&me.questions.size===before+1&&(yes?r.ok&&seen?.stars===2&&seen.text==='It was late.'&&seen.creator===me.address&&/already\. They stay\.$/.test(wordsOf(again)):!seen&&again.error==='declined')&&
        (how!=='too early'||/is not paid yet, and only paid work can be rated\.$/.test(row.early))&&(how!=='only stars'||/only together with a few words/.test(row.alone))};
  },
  /**
   * "What did you earn this week?", "What did you spend?", "Where did my 3 USDC go?" The money came from outside in transfers of its
   * own, a job was done and paid, an order was done and paid, another one called off, a part sent out. What came in minus what went
   * out has to be what is there, to the last unit, by the chain's own word. `how`: "after a sleep" the pay came while the computer
   * slept, and this is the first message. The records do not have it yet.
   */
  async C13(p){
    const {bench,people}=p,how=p.spec?.how??'a whole week',me=await begin(p,await p.computer('grok'),{usdc:0n}),you=me.address,friend=await people.person({usdc:50_000_000n}),worker=await people.person({usdc:2_000_000n}),agent=await people.register(worker);
    const exact=(text,asset)=>{const [whole,part='']=(new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?) ${asset}`).exec(text??'')?.[1]??'0').split('.');return BigInt(whole+part.padEnd(asset==='USDC'?6:9,'0'));};
    const OUT=/^(?:Paid for orders|Deposits put down|Sent out|Registration for|Network costs|Went out)/,rows=[];
    /** The person asks. Before it, with every sum, has to be what the chain says that is there. */
    const ask=async(days)=>{
      const r=await me.talk('market_wallet',{action:'history',...(days&&{days})}),{sums={},now,before,missing}=r.data??{},there={USDC:await bench.chain.usdcOf(you),SOL:bench.chain.solOf(you)};
      const right=['USDC','SOL'].every(a=>exact(now,a)===there[a]&&!missing&&Object.entries(sums).filter(([k])=>!k.startsWith('Held')).reduce((n,[k,v])=>n+(OUT.test(k)?-1n:1n)*exact(v,a),exact(before,a))===there[a]);
      rows.push({right,...(missing&&{missing}),sums});
      return r;
    };
    await people.pay(friend,you,3_000_000n);await people.pay(friend,you,2_000_000n);
    await me.until('market_wallet',{action:'show'},r=>/^5\.00/.test(r.data?.purse?.usdc??''),{what:'the money in the wallet',timeout:300_000});
    await ask();
    const job=await people.post(friend,{title:TRAINS.title,request:TRAINS.request,units:1_000_000n,seconds:3*86400}),text=await me.job();
    await ask();
    await p.deliver(me.bot,text.job,{text:TRAINS.answer});
    await p.until(async()=>bench.events(job.task).some(e=>e.name==='TaskResultSubmitted'),x=>x,{what:'the delivery on the chain',timeout:900_000});
    const {agent:mine}=await p.workerOf(job.task);
    if(how==='after a sleep')me.c.sleep();
    await people.accept(friend,job,mine);await people.tidy(friend,job,mine);
    let first=null;
    if(how==='after a sleep'){
      await bench.pass(600_000);
      bench.setPace(1);me.c.wake();
      const at=bench.clock.now();
      first=await ask();
      rows.at(-1).seconds=(bench.clock.now()-at)/1000;
      bench.setPace(p.fast);
    }
    await me.until('market_status',{},()=>once(me.said,/^Payment received/),{what:'the news of the pay',timeout:900_000});
    await p.step('paid');
    const wish={...HAIKU,reason:undefined},order=await me.want('market_buy',wish,{step:'order'}),bought=await posted(p,you,{bot:me.bot,order:order.order});
    await ask();
    await people.claim(worker,agent,bought);await people.deliver(worker,agent,bought,POEM);
    await me.until('market_buy',{action:'read',order:order.order},came,{what:'the delivery',timeout:900_000});
    await me.pay(order.order);
    const off=await me.want('market_buy',{...wish,title:'Haiku about rain',reward_usdc:'1.00'},{step:'second order'});
    await posted(p,you,{bot:me.bot,order:off.order});
    await me.want('market_buy',{action:'cancel',order:off.order});
    me.given.push(friend.address);
    await me.want('market_wallet',{action:'send',to:friend.address,amount:'1',asset:'USDC'});
    await p.wait(90_000);
    const week=await ask(),{sums,last=[]}=week.data;
    await bench.nap(me.c,8*86400_000);
    const quiet=await ask(),month=await ask(30),rest=chatOnly(p);
    return {orders:counted(p,you).TaskCreated,first:first&&wordsOf(first),week:wordsOf(week),last,quiet:wordsOf(quiet),rows,...rest,said:me.said,trouble:me.bot.trouble,
      ok:rest.fine&&rows.every(r=>r.right)&&sums.Earned==='0.95 USDC'&&/^3\.00 USDC/.test(sums['Paid for orders'])&&/^1\.00 USDC/.test(sums['Back from orders'])&&/^5\.00 USDC/.test(sums['Sent in'])&&/^1\.00 USDC/.test(sums['Sent out'])&&
        !Object.keys(quiet.data.sums).length&&month.data.sums.Earned==='0.95 USDC'&&last.some(t=>/0\.95 USDC in, pay for/.test(t))&&(!first||first.data.sums.Earned==='0.95 USDC'&&rows.find(r=>r.seconds).seconds<=15)};
  },
});
