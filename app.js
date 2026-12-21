import {initializeApp} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {getAuth,onAuthStateChanged,signInWithEmailAndPassword,signOut,createUserWithEmailAndPassword,sendPasswordResetEmail} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {initializeFirestore,persistentLocalCache,persistentMultipleTabManager,writeBatch,waitForPendingWrites,collection,doc,getDoc,getDocs,query as firestoreQuery,where,orderBy,limit,onSnapshot,runTransaction,serverTimestamp,increment,Timestamp} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {firebaseConfig} from "./firebase-config.js";

const app=initializeApp(firebaseConfig),auth=getAuth(app),db=initializeFirestore(app,{localCache:persistentLocalCache({tabManager:persistentMultipleTabManager()})});
const auth2=getAuth(initializeApp(firebaseConfig,"creator")); // only used to create accounts without logging the superadmin out
const TENANT_COLLECTIONS=new Set(["categories","shops","products","batches","movements","sales","priceChanges","heldSales","refunds","settings"]);
const DEFAULT_SUPERMARKET_NAME="De-Rhymes Nigeria Limited (Supermarket) Tanke";
let supermarketId=localStorage.getItem("dr_supermarket")||"";
const query=(base,...constraints)=>TENANT_COLLECTIONS.has(base.id)&&supermarketId
  ?firestoreQuery(base,where("supermarketId","==",supermarketId),...constraints)
  :firestoreQuery(base,...constraints);
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const naira=n=>new Intl.NumberFormat("en-NG",{style:"currency",currency:"NGN"}).format(n||0);
const cpy=n=>n>0?`<button type="button" class="cpy" data-c="${Math.round(n*100)/100}" title="Copy price" aria-label="Copy price">Copy</button>`:"";
const num=id=>parseFloat($(id).value)||0;
const r6=n=>Math.round(n*1e6)/1e6;
// device time, so an offline sale keeps the time it was really made (serverTimestamp would use the sync time)
const nowTs=()=>Timestamp.now();
// Online changes use a transaction. Offline batches stay pending until Firestore acknowledges them.
async function runTx(fn){
  const scoped=t=>{
    const tx={get:r=>t.get(r),set:(r,d,o)=>{t.set(r,stampTenant(r,d),o);return tx},
      update:(r,d)=>{t.update(r,stampTenant(r,d));return tx},delete:r=>{t.delete(r);return tx}};
    return tx
  };
  if(navigator.onLine)return runTransaction(db,async t=>fn(scoped(t)));
  const wb=writeBatch(db),base={get:r=>getDoc(r),set:(r,d,o)=>wb.set(r,d,o),update:(r,d)=>wb.update(r,d),delete:r=>wb.delete(r)};
  const out=await fn(scoped(base));
  netUi(true);
  try{await wb.commit();return out}
  finally{netUi()}}
if("serviceWorker"in navigator)navigator.serviceWorker.register("sw.js").catch(()=>{});
let P=[],PA=[],B=[],ALLB=[],C=[],cur=null,user=null,role="staff",sort={k:"name",d:1},pf="all";
const FEATURES=[
  {id:"dashboard",label:"Dashboard"},
  {id:"sales",label:"Sell and receipts"},
  {id:"sales_report",label:"Sales report (Sales tab)"},
  {id:"accounting",label:"Accounting"},
  {id:"stockin",label:"Receive stock and add products"},
  {id:"stockout",label:"Stock out"},
  {id:"products",label:"View and manage products"},
  {id:"movements",label:"Movements"},
  {id:"transactions",label:"Transactions"},
  {id:"expiry",label:"Batches and expiry"},
  {id:"pricing",label:"Pricing calculator"},
  {id:"analytics",label:"Analytics"},
  {id:"settings",label:"Settings and branches"},
  {id:"refunds",label:"Process refunds"}
];
const DEFAULT_FEATURES=["dashboard","sales","stockin","stockout","products","movements","expiry","pricing"];
const NEW_ACCOUNT_FEATURES=["dashboard"];
let PERMISSIONS=new Set(DEFAULT_FEATURES),hideDashboardMoney=localStorage.getItem("dr_hide_dashboard_money")==="1";
let dashRev=0;
let SM=[],SH=[],ALLSH=[],shop="",ACC={all:true,shops:[],allSupermarkets:false,supermarkets:[]};
let settingsTab="supermarketSettings";
let catalogSyncedAt=0;
const branchStorageKey=()=>`dr_branch_${supermarketId}`;
const stampTenant=(ref,data)=>{
  const name=ref.parent?.id;
  return name&&TENANT_COLLECTIONS.has(name)&&supermarketId&&!data.supermarketId?{...data,supermarketId}:data
};
let heldSales=[],heldSalesUnsub=null,heldSalesLoading=false,heldSalesError="";
let inventoryUnsubs=[],inventoryLive=false,inventoryReadyCancel=null,catalogDataReady=false;
let SV={rv:{el:"slRv",rows:[],shown:[],req:0,built:0,unsub:null},sr:{el:"slSr",rows:[],shown:[],req:0,built:0,unsub:null,rfUnsub:null,rf:[]}};
function stopSalesListeners(){
  Object.values(SV).forEach(s=>{
    s.unsub?.();s.unsub=null;s.rfUnsub?.();s.rfUnsub=null;
    s.req++;s.built=0;s.rows=[];s.shown=[];s.rf=[]
  })
}
const shopIdsOf=c=>Array.isArray(c?.shopIds)?c.shopIds:(c?.shopId?[c.shopId]:[]);
const inShop=(c,id)=>shopIdsOf(c).includes(id);
const isAdmin=()=>["admin","superadmin"].includes(role);
const isSuper=()=>role==="superadmin";
const canFeature=id=>id==="dashboard"||isSuper()||PERMISSIONS.has(id);
const isDefaultSupermarket=s=>s?.id==="default"||s?.isDefault===true;
const supermarketName=s=>isDefaultSupermarket(s)?DEFAULT_SUPERMARKET_NAME:String(s?.name||"");
const allowedSupermarkets=()=>{
  const allowed=isSuper()||ACC.allSupermarkets?SM:SM.filter(s=>ACC.supermarkets.includes(s.id));
  const fallback=SM.find(isDefaultSupermarket);
  return fallback&&!allowed.some(s=>s.id===fallback.id)?[fallback,...allowed]:allowed
};
function updateFeatureNav(){
  document.querySelectorAll("[data-perm]").forEach(b=>{b.hidden=!canFeature(b.dataset.perm)})
  const salesNav=document.querySelector('aside nav button[data-v="sales"]');
  if(salesNav)salesNav.hidden=!(canFeature("sales")||canFeature("sales_report")||canFeature("refunds"))
}
// Branch access is independent from feature access.
const allBranchesInScope=()=>isAdmin()||ACC.all||supermarketId==="default";
const allowedShops=()=>allBranchesInScope()?SH:SH.filter(s=>ACC.shops.includes(s.id));
const inScope=sid=>shop?(sid===shop||(!sid&&allBranchesInScope())):(allBranchesInScope()||!SH.length);
const rfScope=x=>shop?(x.shopId?x.shopId===shop:(x.items||[]).some(i=>prodOf(i.productId))):(allBranchesInScope()||!SH.length);
const titles={dashboard:"Dashboard",products:"Products",stockin:"Receive stock",stockout:"Stock out",movements:"Movements",pricing:"Pricing calculator",expiry:"Batches and expiry",settings:"Settings",product:"Product details",transactions:"Transactions",staff:"Staff accounts",sales:"Sales",accounting:"Accounting",analytics:"Analytics"};
const subs={dashboard:"Today's stock position at a glance.",products:"Search, edit and archive the products you sell.",stockin:"Add a new product, or receive a new batch of an existing one.",stockout:"Record sales, damages, losses and corrections.",movements:"Every stock change, newest first.",pricing:"Work out selling prices from cost, markup, margin or category rules.",expiry:"Track batches and what is close to expiring.",settings:"Manage supermarkets, branches, categories, markup rules and expiry reminders.",product:"Everything about this product in one place.",transactions:"Search any day, week or month and export it as a CSV file.",staff:"Create accounts and choose their feature access.",sales:"Sell products, view receipts and review sales.",accounting:"Compare revenue, cost and profit by supermarket, branch and salesperson.",analytics:"How fast products sell, what earns the most, and where you lose money."};

function toast(m,bad){const t=$("toast");t.textContent=m;t.className="show"+(bad?" bad":"");setTimeout(()=>t.className="",bad?5000:3000)}
document.addEventListener("click",async e=>{const b=e.target.closest(".cpy");if(!b)return;e.preventDefault();e.stopPropagation();
  const v=b.dataset.c;
  try{await navigator.clipboard.writeText(v)}
  catch{const t=document.createElement("textarea");t.value=v;t.style.cssText="position:fixed;opacity:0";document.body.append(t);t.select();try{document.execCommand("copy")}catch{}t.remove()}
  b.textContent="Copied";b.classList.add("done");toast("Copied "+naira(Number(v)));
  setTimeout(()=>{b.textContent="Copy";b.classList.remove("done")},1500)});
async function guard(btn,fn){btn.disabled=true;try{await fn()}catch(e){console.error(e);toast((e.message||"Something went wrong. Nothing was saved.")+(e.code?` (${e.code})`:""),true)}finally{btn.disabled=false}}
function applyTheme(theme,persist=false){
  const dark=theme==="dark";
  document.documentElement.dataset.theme=dark?"dark":"light";
  const button=$("themeToggle");
  if(button){button.textContent=dark?"☀ Light mode":"◐ Dark mode";button.setAttribute("aria-label",`Switch to ${dark?"light":"dark"} mode`)}
  const meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.content=dark?"#0b1120":"#f5f7fb";
  if(persist){
    try{localStorage.setItem("dr_theme",dark?"dark":"light")}
    catch(e){toast("Theme changed, but this browser could not save your preference.",true)}
  }
}
applyTheme(document.documentElement.dataset.theme);
$("themeToggle").onclick=()=>applyTheme(document.documentElement.dataset.theme==="dark"?"light":"dark",true);

async function migrateLegacyRecords(defaultId){
  for(const name of TENANT_COLLECTIONS){
    $("dashboard").innerHTML=`<p class="empty">Migrating legacy ${esc(name)} records to the default supermarket…</p>`;
    try{
      const snapshot=await getDocs(collection(db,name));
      for(let i=0;i<snapshot.docs.length;i+=450){
        const batch=writeBatch(db),chunk=snapshot.docs.slice(i,i+450);
        chunk.filter(d=>!d.data().supermarketId)
          .forEach(d=>batch.update(d.ref,{supermarketId:defaultId}));
        if(chunk.some(d=>!d.data().supermarketId))await batch.commit()
      }
    }catch(e){
      throw Object.assign(new Error(`Could not migrate ${name}: ${e?.message||String(e)}`),{code:e?.code||"migration/failed"})
    }
  }
  $("dashboard").innerHTML='<p class="empty">Updating supermarket access for user accounts…</p>';
  try{
    const users=await getDocs(collection(db,"users"));
    for(let i=0;i<users.docs.length;i+=450){
      const batch=writeBatch(db),rows=users.docs.slice(i,i+450).filter(d=>{
        const data=d.data();
        return data.role==="superadmin"?data.allSupermarkets!==true:!Array.isArray(data.supermarkets)
      });
      rows.forEach(d=>batch.update(d.ref,d.data().role==="superadmin"
        ?{allSupermarkets:true}:{supermarkets:[defaultId],allSupermarkets:false}));
      if(rows.length)await batch.commit()
    }
  }catch(e){
    throw Object.assign(new Error(`Could not migrate user access: ${e?.message||String(e)}`),{code:e?.code||"migration/failed"})
  }
}
async function initializeSupermarkets(profile){
  let snapshot=await getDocs(collection(db,"supermarkets"));
  let defaultDoc=snapshot.docs.find(d=>d.id==="default");
  if(!defaultDoc){
    if(!isSuper())throw new Error("The account owner must create the default supermarket first.");
    await runTx(t=>t.set(doc(db,"supermarkets","default"),{
      name:DEFAULT_SUPERMARKET_NAME,isDefault:true,migrationComplete:false,createdAt:serverTimestamp()
    }));
    snapshot=await getDocs(collection(db,"supermarkets"));
    defaultDoc=snapshot.docs.find(d=>d.id==="default")
  }
  if(!defaultDoc)throw new Error("Could not initialize the default supermarket.");
  if(isSuper()&&defaultDoc.data().name!==DEFAULT_SUPERMARKET_NAME){
    await runTx(t=>t.update(doc(db,"supermarkets",defaultDoc.id),{name:DEFAULT_SUPERMARKET_NAME,updatedAt:serverTimestamp()}));
    snapshot=await getDocs(collection(db,"supermarkets"));
    defaultDoc=snapshot.docs.find(d=>d.id==="default")
  }
  if(defaultDoc.data().migrationComplete!==true){
    if(!isSuper())throw new Error(`The account owner must sign in once to move existing records into ${DEFAULT_SUPERMARKET_NAME}.`);
    await migrateLegacyRecords(defaultDoc.id);
    await runTx(t=>t.update(doc(db,"supermarkets",defaultDoc.id),{migrationComplete:true,updatedAt:serverTimestamp()}));
    snapshot=await getDocs(collection(db,"supermarkets"));
  }
  SM=snapshot.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  const memberships=[...new Set([...(Array.isArray(profile.supermarkets)?profile.supermarkets:[]),"default"])];
  const allSupermarkets=isSuper()||profile.allSupermarkets===true;
  const allowed=allSupermarkets?SM:SM.filter(s=>memberships.includes(s.id));
  if(!allowed.length)throw new Error("No supermarket has been assigned to your account. Ask the account owner.");
  ACC={
    all:isAdmin()||profile.allShops===true||!Array.isArray(profile.shops),
    shops:Array.isArray(profile.shops)?profile.shops:[],
    allSupermarkets,
    supermarkets:memberships
  };
  supermarketId=allowed.some(s=>s.id===localStorage.getItem("dr_supermarket"))
    ?localStorage.getItem("dr_supermarket")
    :(allowed.some(s=>s.id==="default")?"default":allowed[0].id);
  localStorage.setItem("dr_supermarket",supermarketId);
  shop=localStorage.getItem(branchStorageKey())||(supermarketId==="default"?localStorage.getItem("dr_shop"):"")||"";
  if(shop)localStorage.setItem(branchStorageKey(),shop)
}

// ---- auth
$("loginForm").onsubmit=async e=>{e.preventDefault();$("loginErr").textContent="";
  try{let id=$("email").value.trim();
    if(!id.includes("@")){const s=await getDoc(doc(db,"usernames",id.toLowerCase()));if(!s.exists())throw 0;id=s.data().email}
    await signInWithEmailAndPassword(auth,id,$("password").value)}
  catch{$("loginErr").textContent="Wrong username, email or password."}};
$("logout").onclick=()=>signOut(auth);
$("showPw").onclick=()=>{const i=$("password"),s=i.type==="password";i.type=s?"text":"password";$("showPw").textContent=s?"Hide":"Show"};
onAuthStateChanged(auth,async u=>{user=u;$("login").hidden=!!u;$("app").hidden=!u;
  stopInventorySync();stopSalesListeners();
  catalogDataReady=false;
  P=[];PA=[];B=[];ALLB=[];C=[];SH=[];
  heldSalesUnsub?.();heldSalesUnsub=null;heldSales=[];heldSalesLoading=!!u;heldSalesError="";heldSalesOpen=false;renderHeldSales();
  if(u){$("meName").textContent=u.email;
    try{const r=await getDoc(doc(db,"users",u.uid)),d=r.exists()?r.data():{};
      if(d.active===false){$("loginErr").textContent="This account has been deactivated.";await signOut(auth);return}
      role=d.role||"custom";
      PERMISSIONS=new Set(Array.isArray(d.permissions)?d.permissions:role==="admin"?FEATURES.map(f=>f.id):DEFAULT_FEATURES);
      $("meName").textContent=d.name||d.username||u.email;
      document.body.classList.toggle("staff",!isAdmin());
      document.body.classList.toggle("nosa",!isSuper());
      document.body.classList.toggle("super",isSuper());
      updateFeatureNav();
      await initializeSupermarkets(d);
      supermarketUi();shopUi();show("dashboard");
      startHeldSalesSync(u.uid);
      const inventoryReady=startInventorySync();
      await Promise.all([load(),rcLoad(),inventoryReady]);
      if(auth.currentUser?.uid!==u.uid)return}
    catch(e){
      console.error(e);
      const code=e?.code||"unknown",message=e?.message||"Unexpected startup error.";
      $("dashboard").innerHTML=`<p class="empty">${code==="permission-denied"
        ?"Data access was denied. Confirm this account's supermarket access and deployed Firestore rules."
        :`Could not initialize supermarket data (${esc(code)}): ${esc(message)}`}</p>`;
      toast(`Could not initialize supermarket data (${code}): ${message}`,true)
    }}});

// ---- helpers: packs, categories, expiry windows
// Every product has an implicit base unit (qty 1). Extra packs are stored in p.packs as {name,qty,price?}, qty = base units inside.
const packsOf=p=>{const base={name:p.unit||"unit",qty:1};
  const ex=Array.isArray(p.packs)?p.packs:(p.packSize>1?[{name:"Carton",qty:p.packSize}]:[]);
  return [base,...ex.filter(x=>x.qty>0)]};
const packSel=(id,p)=>{$(id).innerHTML=p?packsOf(p).map((x,i)=>`<option value="${i}">${esc(x.name)}${x.qty>1?` (${x.qty} ${esc(p.unit)})`:""}</option>`).join(""):'<option value="">Select a product first</option>'};
const catOf=p=>C.find(c=>c.name===p?.category);
// minimum stock comes from the product's category; products in a category without one fall back to their own saved minimum (default 5)
const minOf=p=>{const m=catOf(p)?.minStock;return m===""||m==null?(Number(p.minStock)||5):Number(m)};
const isOut=p=>p.stock<=0,isLow=p=>p.stock>0&&p.stock<=minOf(p);
const windowDays=p=>(Number(catOf(p)?.expiryMonths)||1)*30;
const daysTo=b=>b.expiry?Math.ceil((b.expiry.toDate()-new Date())/864e5):null;
const live=B=>B.filter(b=>b.qtyRemaining>0);
const prodOf=id=>P.find(p=>p.id===id);
const MISC_CATEGORY="Miscellaneous";
const productCategory=p=>String(p?.category||"").trim()||MISC_CATEGORY;
const incompleteProductFields=p=>{
  const missing=[];
  if(!String(p?.name||"").trim())missing.push("name");
  if(!String(p?.category||"").trim())missing.push("category");
  if(!String(p?.unit||"").trim())missing.push("base unit");
  if(!(Number(p?.cost)>0))missing.push("cost");
  if(!(Number(p?.price)>0))missing.push("retail price");
  return missing
};
const batchWindow=b=>windowDays(prodOf(b.productId));
const TEST={"<":(c,v)=>c<v,"<=":(c,v)=>c<=v,">":(c,v)=>c>v,">=":(c,v)=>c>=v,"=":(c,v)=>c===v,"<>":(c,v)=>c!==v};
// returns {retail, wholesale} (either may be null) or null when nothing matches
function ruleMarkup(cat,cost){if(!cat)return null;
  const n=v=>v===""||v==null?null:Number(v);
  for(const r of cat.rules||[])if(TEST[r.op]?.(cost,Number(r.value)))return{retail:n(r.markup),wholesale:n(r.wholesale)};
  const d={retail:n(cat.defaultMarkup),wholesale:n(cat.defaultWholesale)};
  return d.retail==null&&d.wholesale==null?null:d}
function automaticProductPricing(){
  const costInput=$("ns_c").value.trim(),rawQty=$("ns_q").value.trim();
  const purchaseCost=Number(costInput),extra=num("ns_x");
  if(!costInput||!Number.isFinite(purchaseCost)||purchaseCost<=0)throw new Error("Enter a valid unit cost to apply category pricing.");
  const packs=[{name:$("p_unit").value.trim()||"unit",qty:1},...readPacks(false)];
  const pack=packs[Number($("ns_u").value)]||packs[0],qty=rawQty===""?0:Number(rawQty);
  if(!Number.isFinite(qty)||qty<0)throw new Error("Enter a valid opening quantity.");
  if(!Number.isFinite(extra)||extra<0)throw new Error("Enter valid extra costs.");
  if(qty===0&&extra>0)throw new Error("Enter an opening quantity to include extra costs in automatic pricing.");
  const units=qty>0?r6(qty*pack.qty):0;
  const cost=Math.round((qty>0?(purchaseCost*qty+extra)/units:purchaseCost/pack.qty)*100)/100;
  if(!Number.isFinite(cost)||cost<=0)throw new Error("The unit cost must be greater than zero.");
  const cat=C.find(c=>c.name===$("p_category").value),markup=ruleMarkup(cat,cost);
  if(!markup||markup.retail==null)throw new Error(`No retail category markup rule matches at ${naira(cost)}. Add a matching rule in Settings.`);
  const roundUp=n=>Math.ceil(n-1e-9);
  return{
    cost,
    price:roundUp(cost*(1+markup.retail/100)),
    wholesalePrice:markup.wholesale==null?null:roundUp(cost*(1+markup.wholesale/100)),
    packs:readPacks(false).map(p=>{
      const{wholesale,...packData}=p;
      return{...packData,price:roundUp(cost*p.qty*(1+markup.retail/100)),
        ...(markup.wholesale==null?{}:{wholesale:roundUp(cost*p.qty*(1+markup.wholesale/100))})}
    })
  }
}
function updateAutomaticProductPricing(){
  const enabled=$("p_autoPrice").checked;
  $("p_price").disabled=enabled;$("p_wprice").disabled=enabled;
  document.querySelectorAll("#packRows .pk_p,#packRows .pk_w").forEach(i=>i.disabled=enabled);
  if(!enabled){$("p_autoHint").textContent="";return}
  try{
    const prices=automaticProductPricing();
    $("p_price").value=prices.price;
    $("p_wprice").value=prices.wholesalePrice??"";
    let packIndex=0;
    document.querySelectorAll("#packRows .packrow").forEach(row=>{
      const name=row.querySelector(".pk_n").value.trim(),qty=Number(row.querySelector(".pk_q").value);
      if(!name||!(qty>0))return;
      const pack=prices.packs[packIndex++];
      if(!pack)return;
      row.querySelector(".pk_p").value=pack.price;
      row.querySelector(".pk_w").value=pack.wholesale??"";
    });
    $("p_autoHint").textContent=`Prices use the category markup at ${naira(prices.cost)} unit cost.`;
  }catch(e){
    $("p_price").value="";$("p_wprice").value="";
    document.querySelectorAll("#packRows .pk_p,#packRows .pk_w").forEach(i=>{i.value=""});
    $("p_autoHint").textContent=e.message;
  }
}

// ---- data
function applyInventoryData(){
  if(!catalogDataReady)return;
  const okShops=allowedShops();
  if(shop&&!okShops.some(x=>x.id===shop)){shop="";localStorage.removeItem(branchStorageKey())}
  if(!allBranchesInScope()&&!shop&&okShops.length){shop=okShops[0].id;localStorage.setItem(branchStorageKey(),shop)}
  const noAccess=!allBranchesInScope()&&SH.length>0&&!shop;
  const names=new Set(C.filter(x=>!shop||inShop(x,shop)).map(x=>x.name));
  const hasMiscCategory=C.some(x=>x.name===MISC_CATEGORY);
  P=noAccess?[]:PA.filter(x=>!shop||names.has(x.category)||!x.category||(!hasMiscCategory&&x.category===MISC_CATEGORY));
  const ids=new Set(P.map(x=>x.id));
  B=ALLB.filter(x=>ids.has(x.productId));
  supermarketUi();shopUi();fillCats($("p_category").value);badges();
  refreshStockViews()
}
async function load(){
  let p,b,c,s;
  if(inventoryLive)[c,s]=await Promise.all([getDocs(query(collection(db,"categories"))),getDocs(query(collection(db,"shops")))]);
  else[p,b,c,s]=await Promise.all([getDocs(query(collection(db,"products"))),getDocs(query(collection(db,"batches"))),getDocs(query(collection(db,"categories"))),getDocs(query(collection(db,"shops")))]);
  catalogSyncedAt=Date.now();
  SH=s.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  C=c.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  if(p)PA=p.docs.map(d=>({id:d.id,...d.data()})).filter(x=>!x.archived);
  if(b)ALLB=b.docs.map(d=>({id:d.id,...d.data()}));
  catalogDataReady=true;
  applyInventoryData();
  if(!isAdmin()&&!ACC.all&&SH.length&&!shop)toast("No branch has been assigned to your account. Ask the account owner.",true)
}
function stopInventorySync(){
  inventoryUnsubs.forEach(unsub=>unsub());inventoryUnsubs=[];inventoryLive=false;
  const cancel=inventoryReadyCancel;inventoryReadyCancel=null;cancel?.()
}
function startInventorySync(){
  stopInventorySync();
  inventoryLive=true;
  const readySeen={products:false,batches:false};let settled=false,resolveReady,rejectReady;
  const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});
  inventoryReadyCancel=()=>{if(!settled){settled=true;resolveReady()}};
  const markReady=key=>{
    if(readySeen[key])return;
    readySeen[key]=true;
    if(readySeen.products&&readySeen.batches&&!settled){settled=true;inventoryReadyCancel=null;resolveReady()}
  };
  const fail=(label,error)=>{
    inventoryLive=false;console.error(error);toast(`Live ${label} updates failed. Refresh to see the latest stock.`,true);
    if(!settled){settled=true;inventoryReadyCancel=null;rejectReady(error)}
  };
  inventoryUnsubs=[
    onSnapshot(query(collection(db,"products")),snapshot=>{
      PA=snapshot.docs.map(d=>({id:d.id,...d.data()})).filter(x=>!x.archived);applyInventoryData();markReady("products")
    },error=>fail("product",error)),
    onSnapshot(query(collection(db,"batches")),snapshot=>{
      ALLB=snapshot.docs.map(d=>({id:d.id,...d.data()}));applyInventoryData();markReady("batches")
    },error=>fail("batch",error))
  ]
  return ready
}
function refreshStockViews(){
  const active=document.querySelector("main>section.on")?.id;
  if(active==="dashboard")dash().catch(e=>console.error(e));
  else if(active==="products")prodTable();
  else if(active==="product")prodDetail().catch(e=>console.error(e));
  else if(active==="expiry")expiry();
  else if(active==="sales"){
    slListDraw();
    const p=prodOf($("sl_p").value);
    if(p){$("sl_card").innerHTML=`<b>${esc(p.name)}</b><small>${esc(p.sku)} · ${esc(productCategory(p))} · ${p.stock} ${esc(p.unit)} in stock</small>`;slHint()}
  }else if(active==="stockin"){
    const p=prodOf($("in_p").value);if(p)$("in_i").textContent=`In stock: ${p.stock} ${p.unit}`
  }else if(active==="stockout"&&$("out_p").value)outHint()
}
function badges(){
  const n=P.filter(p=>isOut(p)||isLow(p)).length,e=live(B).filter(b=>b.expiry&&daysTo(b)<=batchWindow(b)).length;
  const set=(id,v)=>{$(id).hidden=!v;$(id).textContent=v};set("bLow",n);set("bExp",e)}
function fillCats(keep,extra){
  const names=C.filter(c=>!shop||inShop(c,shop)).map(c=>c.name);if(extra&&!names.includes(extra))names.push(extra);
  if(!C.some(c=>c.name===MISC_CATEGORY)&&!names.includes(MISC_CATEGORY))names.push(MISC_CATEGORY);
  $("p_category").innerHTML=`<option value="">${C.length?"Select category":"No categories yet, add one in Settings"}</option>`+names.map(n=>`<option value="${esc(n)}">${esc(n)}</option>`).join("");
  if(keep&&names.includes(keep))$("p_category").value=keep;
  else if(!keep)$("p_category").value=MISC_CATEGORY}

// ---- nav
function show(v){
  const feature=v==="product"?"products":v;
  const allowed=v==="stockin"?(canFeature("stockin")||canFeature("products"))
    :v==="sales"?(canFeature("sales")||canFeature("sales_report")||canFeature("refunds")):canFeature(feature);
  if(v!=="staff"&&!allowed){toast("You do not have access to that feature.",true);v="dashboard"}
  if(v==="staff"&&!isSuper()){toast("Only the account owner can manage accounts.",true);v="dashboard"}
  if(v!=="sales")slFsOff();
  document.querySelectorAll("main>section").forEach(s=>s.classList.toggle("on",s.id===v));
  document.querySelectorAll("aside nav button").forEach(b=>b.classList.toggle("on",b.dataset.v===(v==="product"?"products":v)));
  $("title").textContent=titles[v];$("sub").textContent=subs[v];$("side").classList.remove("open");
  const render=({dashboard:dash,products:prodTable,product:prodDetail,movements:moves,transactions:txView,expiry:expiry,pricing:calc,settings:settingsView,staff:staffView,sales:salesView,accounting:accountingView,analytics:anView})[v];
  const result=render?.();
  if(result?.catch)result.catch(e=>{console.error(e);toast(`Could not load ${titles[v]||"this page"}. Check your connection and permissions.`,true)})}
const go=async v=>{
  if(!catalogDataReady||!inventoryLive||Date.now()-catalogSyncedAt>30000){
    try{await load()}catch(e){toast("Could not refresh data.",true)}
  }
  show(v)
};
// ---- supermarkets and branches
function supermarketUi(){
  const allowed=allowedSupermarkets();
  $("supermarketSel").innerHTML=allowed.map(s=>`<option value="${s.id}">${esc(supermarketName(s))}</option>`).join("");
  $("supermarketSel").value=supermarketId
}
function shopUi(){$("shopSel").innerHTML=(allBranchesInScope()?'<option value="">All branches</option>':"")+allowedShops().map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join("");$("shopSel").value=shop}
$("supermarketSel").onchange=async()=>{
  const next=$("supermarketSel").value;
  if(!allowedSupermarkets().some(s=>s.id===next)||next===supermarketId)return;
  if(CART.length&&!confirm("Changing supermarket clears the current cart. Continue?")){$("supermarketSel").value=supermarketId;return}
  const view=document.querySelector("main>section.on")?.id||"dashboard",previousId=supermarketId,previousShop=shop,previousCart=[...CART];
  supermarketId=next;localStorage.setItem("dr_supermarket",supermarketId);shop=localStorage.getItem(branchStorageKey())||"";CART=[];
  stopInventorySync();stopSalesListeners();heldSalesUnsub?.();heldSalesUnsub=null;
  catalogDataReady=false;
  const ready=startInventorySync();
  try{
    await Promise.all([load(),rcLoad(),ready]);
    startHeldSalesSync(user.uid);
    show(view)
  }catch(e){
    console.error(e);stopInventorySync();stopSalesListeners();heldSalesUnsub?.();heldSalesUnsub=null;
    supermarketId=previousId;localStorage.setItem("dr_supermarket",supermarketId);shop=previousShop;
    localStorage.setItem(branchStorageKey(),shop);CART=previousCart;catalogDataReady=false;
    const restoreReady=startInventorySync();
    try{await Promise.all([load(),rcLoad(),restoreReady]);startHeldSalesSync(user.uid);show(view);slCartDraw()}
    catch(restoreError){console.error(restoreError);toast("Could not switch or restore the supermarket data. Refresh and check your connection and permissions.",true);return}
    toast("Could not switch supermarket. Your previous supermarket and cart were restored.",true)
  }
};
$("shopSel").onchange=()=>{const next=$("shopSel").value;
  if(next===shop)return;
  if(CART.length&&!confirm("Changing branch clears the current cart. Continue?")){$("shopSel").value=shop;return}
  shop=next;localStorage.setItem(branchStorageKey(),shop);
  CART=[];
  applyInventoryData();
  const v=document.querySelector("main>section.on")?.id||"dashboard";show(v==="product"?"products":v)};
const shCatDraw=on=>{on=new Set(on);$("shCatList").innerHTML=C.length?C.map(c=>`<label><input type="checkbox" class="sh_c" value="${c.id}"${on.has(c.id)?" checked":""}> ${esc(c.name)}</label>`).join(""):'<small class="hint">No categories yet. Add them below, then edit this branch to tick them.</small>'};
const csSel=()=>[...document.querySelectorAll("#cs_shops input:checked")].map(i=>i.value);
const csShopsDraw=on=>{on=new Set(on);$("cs_shops").innerHTML=SH.length?SH.map(s=>`<label><input type="checkbox" value="${s.id}"${on.has(s.id)?" checked":""}> ${esc(s.name)}</label>`).join(""):'<small class="hint">No branches yet. Create a branch first.</small>'};
function shopsView(){
  const sid=$("sh_id").value;
  shCatDraw(sid?C.filter(c=>inShop(c,sid)).map(c=>c.id):[...document.querySelectorAll("#shCatList input:checked")].map(i=>i.value));
  csShopsDraw(csSel());
  $("shList").innerHTML=SH.length?"<table><tr><th>Branch</th><th>Categories</th><th></th></tr>"+SH.map(s=>`<tr><td>${esc(s.name)}</td><td style="white-space:normal">${esc(C.filter(c=>inShop(c,s.id)).map(c=>c.name).join(", ")||"None yet")}</td><td><button class="btn sm ghost" data-she="${s.id}">Edit</button> <button class="btn sm ghost" data-shd="${s.id}">Delete</button></td></tr>`).join("")+"</table>":'<p class="empty">No branches yet. Create your first one above, then tick the categories it sells.</p>'}
$("shList").addEventListener("click",e=>{
  const r=e.target.closest("[data-she]"),d=e.target.closest("[data-shd]");
  if(r){const s=SH.find(x=>x.id===r.dataset.she);$("sh_id").value=s.id;$("sh_name").value=s.name;shCatDraw(C.filter(c=>inShop(c,s.id)).map(c=>c.id));scrollTo(0,0)}
  if(d)guard(d,async()=>{const s=SH.find(x=>x.id===d.dataset.shd);
    if(C.some(c=>inShop(c,s.id)))throw new Error("Categories are still ticked for this branch. Edit the branch and untick them first.");
    if(!confirm(`Delete branch "${s.name}"?`))return;
    await runTx(async t=>t.delete(doc(db,"shops",s.id)));await load();settingsView();toast("Branch deleted")})});
$("shReset").onclick=()=>{$("shForm").reset();$("sh_id").value="";shCatDraw([])};
$("shForm").onsubmit=e=>{e.preventDefault();guard($("shSave"),async()=>{
  const id=$("sh_id").value,name=$("sh_name").value.trim();
  if(!name)throw new Error("Enter a branch name.");
  if(SH.some(s=>s.name.toLowerCase()===name.toLowerCase()&&s.id!==id))throw new Error("That branch already exists.");
  const ticked=new Set([...document.querySelectorAll("#shCatList input:checked")].map(i=>i.value));
  const ref=id?doc(db,"shops",id):doc(collection(db,"shops"));
  await runTx(async t=>{
    t.set(ref,{name,updatedAt:serverTimestamp()});
    C.forEach(c=>{const cur=shopIdsOf(c),has=cur.includes(ref.id),want=ticked.has(c.id);
      if(has!==want)t.update(doc(db,"categories",c.id),{shopIds:want?[...cur,ref.id]:cur.filter(x=>x!==ref.id),updatedAt:serverTimestamp()})})});
  $("shReset").click();await load();settingsView();toast("Branch saved")})};
document.querySelectorAll("aside nav button").forEach(b=>b.onclick=()=>{pf="all";go(b.dataset.v)});
document.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>go(b.dataset.go));
$("newProd").onclick=async()=>{await go("stockin");setMode("new");$("pReset").click();$("p_name").focus()};
$("menu").onclick=()=>$("side").classList.toggle("open");
$("scrim").onclick=()=>$("side").classList.remove("open");
function setMode(m){document.querySelectorAll("#inMode button").forEach(b=>{const on=b.dataset.m===m;b.classList.toggle("on",on);b.setAttribute("aria-pressed",on)});$("pForm").hidden=m!=="new";$("inForm").hidden=m!=="batch"}
document.querySelectorAll("#inMode button").forEach(b=>b.onclick=()=>setMode(b.dataset.m));

// ---- dashboard (all figures computed from stored records)
const DAYS=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const chart=s=>{const mx=Math.max(1,...s.flat());return `<div class="chart">${DAYS.map((d,i)=>`<div class="col"><div class="bars">${s.map((a,k)=>`<i class="c${k}" style="height:${Math.max(a[i]/mx*100,1.2)}%" title="${a[i]}"></i>`).join("")}</div><small>${d}</small></div>`).join("")}</div>`};
async function dash(){
  const rev=++dashRev;
  if(!catalogDataReady){$("dashboard").innerHTML='<p class="empty">Loading dashboard…</p>';return}
  $("dashboard").innerHTML='<p class="empty">Loading dashboard…</p>';
  const low=P.filter(isLow),out=P.filter(isOut);
  const lb=live(B).filter(b=>b.expiry),exp=lb.filter(b=>daysTo(b)<0),soon=lb.filter(b=>daysTo(b)>=0&&daysTo(b)<=batchWindow(b));
  const financialAccess=canFeature("accounting");
  const cost=financialAccess?P.reduce((s,p)=>s+p.stock*p.cost,0):0,retail=financialAccess?P.reduce((s,p)=>s+p.stock*p.price,0):0,units=P.reduce((s,p)=>s+p.stock,0);
  const st=(l,v,sub,c="",tone="b",f="")=>`<div class="stat ${tone} ${c}"${f?` data-f="${f}" tabindex="0" role="button"`:""}><small>${l}</small><b>${v}</b><em>${sub||"&nbsp;"}</em></div>`;
  const cat={};if(financialAccess)P.forEach(p=>cat[p.category]=(cat[p.category]||0)+p.stock*p.cost);
  const cats=Object.entries(cat).sort((a,b)=>b[1]-a[1]),cmax=Math.max(1,...cats.map(c=>c[1]));
  const ws=new Date();ws.setHours(0,0,0,0);ws.setDate(ws.getDate()-ws.getDay());
  let m;
  try{m=await getDocs(query(collection(db,"movements"),where("at",">=",Timestamp.fromDate(ws)),orderBy("at","desc")))}
  catch(e){
    console.error(e);
    if(rev===dashRev)$("dashboard").innerHTML=`<p class="empty">${e.code==="permission-denied"
      ?"Dashboard access was denied. Deploy the updated Firestore rules and confirm this account's permissions."
      :e.code==="failed-precondition"
        ?"A Firestore index is missing or still building. Deploy firestore.indexes.json and wait for the index to finish building."
        :e.code==="unavailable"
          ?"Firestore is unavailable. Check your connection and try again."
          :`Could not load dashboard data (${esc(e.code||"unknown error")}). Check your connection and Firestore indexes.`}</p>`;
    return
  }
  if(rev!==dashRev)return;
  const mv=m.docs.map(d=>d.data()).filter(x=>!shop||prodOf(x.productId));
  const inn=Array(7).fill(0),outq=Array(7).fill(0);
  mv.forEach(x=>{const t=x.at?.toDate();if(!t||t<ws)return;if(x.qty>0)inn[t.getDay()]+=x.qty;else outq[t.getDay()]-=x.qty});
  const pn=id=>esc(prodOf(id)?.name||"Archived product");
  const li=(a,f,e="Nothing to show.")=>a.length?a.map(f).join(""):`<p class="empty">${e}</p>`;
  const money=n=>hideDashboardMoney?"••••":naira(n),secured=(l,v,sub,c="")=>financialAccess?st(l,money(v),sub,c):`<div class="stat secured"><small>${l}</small><b aria-label="Restricted financial value">🔒 Restricted</b><em>Accounting permission required</em></div>`;
  $("dashboard").innerHTML=`${financialAccess?`<div class="dash-tools"><button type="button" class="btn ghost sm" id="dashMoneyToggle" aria-pressed="${hideDashboardMoney}">${hideDashboardMoney?"Show financial values":"Hide financial values"}</button></div>`:""}<div class="stats">
    ${st("Total products",P.length,P.length+" active","","p","all")}${st("Units in stock",units.toLocaleString("en-NG"),"across all products","","p")}${secured("Inventory cost value",cost,"what the stock cost you")}${secured("Potential retail value",retail,"if all sold at current prices")}
    ${secured("Estimated potential profit",retail-cost,"retail minus cost","p")}${st("Low stock",low.length,out.length+" out of stock",low.length||out.length?"warn":"","b","low")}
    ${st("Expiring soon",soon.length,"within each category's reminder",soon.length?"warn":"","b","expiry")}${st("Expired with stock",exp.length,"remove or write off",exp.length?"bad":"","b","expiry")}</div>
  <div class="cols">
  <div class="panel"><h4>Low-stock alerts</h4>${li(out.concat(low),p=>`<div class="li"><span>${esc(p.name)}<small>${p.stock} ${esc(p.unit)} left, minimum ${minOf(p)}</small></span><span class="tag ${isOut(p)?"t-bad":"t-warn"}">${isOut(p)?"Out":"Low"}</span></div>`,"Every product is above its minimum stock.")}</div>
  <div class="panel"><h4>Expiry alerts</h4>${li(exp.concat(soon),b=>`<div class="li"><span>${pn(b.productId)}<small>Batch ${esc(b.batchNo)}, ${b.qtyRemaining} left</small></span><span class="tag ${daysTo(b)<0?"t-bad":"t-warn"}">${daysTo(b)<0?"Expired":daysTo(b)+" days"}</span></div>`,"No batches are close to expiring.")}</div>
  <div class="panel"><h4>Stock received vs removed (this week)</h4>${chart([inn,outq])}<div class="legend"><span><i></i>Received</span><span><i class="c1"></i>Removed</span></div></div>
  <div class="panel"><h4>Recent movements</h4>${li(mv.slice(0,8),x=>`<div class="li"><span>${esc(x.reason)}<small>${pn(x.productId)}</small></span><b class="${x.qty>0?"pos":"neg"}">${x.qty>0?"+":""}${x.qty}</b></div>`,"No movements yet.")}</div>
  <div class="panel wide"><h4>Inventory value by category</h4>${!financialAccess?'<p class="empty">🔒 Accounting permission required to view inventory values.</p>':cats.length?cats.map(([c,v])=>`<div class="pb"><div><span>${esc(c)}</span><span>${money(v)}</span></div>${hideDashboardMoney?"":`<div class="pbar"><i style="width:${v/cmax*100}%"></i></div>`}</div>`).join(""):'<p class="empty">Nothing to show.</p>'}</div>
  </div>`;
  if(financialAccess)$("dashMoneyToggle").onclick=()=>{hideDashboardMoney=!hideDashboardMoney;
      try{localStorage.setItem("dr_hide_dashboard_money",hideDashboardMoney?"1":"0")}
      catch(e){toast("Financial values changed, but this browser could not save the preference.",true)}
      dash()};
  $("dashboard").querySelectorAll(".stat[data-f]").forEach(s=>{const f=s.dataset.f,fn=()=>{if(f==="expiry")go("expiry");else{pf=f;go("products")}};s.onclick=fn;s.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();fn()}}});
}

// ---- products
function prodTable(){
  const q=$("pSearch").value.toLowerCase();
  const cnt={all:P.length,low:P.filter(isLow).length,out:P.filter(isOut).length};
  document.querySelectorAll("#pChips button").forEach(b=>{b.classList.toggle("on",b.dataset.f===pf);b.setAttribute("aria-pressed",b.dataset.f===pf);b.querySelector("b").textContent=cnt[b.dataset.f]});
  const rows=P.filter(p=>[p.name,p.sku,p.barcode,productCategory(p)].join(" ").toLowerCase().includes(q))
    .filter(p=>pf==="low"?isLow(p):pf==="out"?isOut(p):true)
    .sort((a,b)=>{const x=a[sort.k]??"",y=b[sort.k]??"";return(typeof x==="string"?x.toLowerCase()>y.toLowerCase():x>y)?sort.d:-sort.d});
  const th=(k,l)=>`<th data-k="${k}" aria-sort="${sort.k===k?(sort.d>0?"ascending":"descending"):"none"}">${l}${sort.k===k?(sort.d>0?" ▲":" ▼"):""}</th>`;
  $("pTable").innerHTML=rows.length?`<table><tr>${th("name","Name")}${th("sku","SKU")}${th("category","Category")}<th>Packs</th>${th("cost","Cost")}${th("price","Price")}${th("stock","Stock")}<th>Min</th><th></th></tr>`+
    rows.map(p=>{const missing=incompleteProductFields(p);return`<tr><td><button type="button" class="plink" data-o="${p.id}">${esc(p.name)}</button>${missing.length?` <span class="tag t-warn" title="Missing: ${esc(missing.join(", "))}">Incomplete</span>`:""}</td><td>${esc(p.sku)}</td><td>${esc(productCategory(p))}</td>
    <td>${packsOf(p).slice(1).map(x=>`${esc(x.name)} ×${x.qty}`).join(", ")||"—"}</td>
    <td>${naira(p.cost)}</td><td>${naira(p.price)}${cpy(p.price)}</td>
    <td>${p.stock} ${esc(p.unit)} ${isOut(p)?'<span class="tag t-bad">Out</span>':isLow(p)?'<span class="tag t-warn">Low</span>':""}</td>
    <td>${minOf(p)}</td>
    <td>${canFeature("products")?`<button class="btn sm ghost" data-e="${p.id}">Edit</button> <button class="btn sm ghost" data-a="${p.id}">Archive</button>`:""}</td></tr>`}).join("")+"</table>":`<p class="empty">${P.length?"No products match your search or filter.":"No products yet. Add your first one from Receive stock."}</p>`;
  $("pTable").querySelectorAll("th[data-k]").forEach(h=>h.onclick=()=>{sort={k:h.dataset.k,d:sort.k===h.dataset.k?-sort.d:1};prodTable()});
  $("pTable").querySelectorAll("[data-o]").forEach(b=>b.onclick=()=>openProduct(b.dataset.o));
  $("pTable").querySelectorAll("[data-e]").forEach(b=>b.onclick=()=>edit(b.dataset.e));
  $("pTable").querySelectorAll("[data-a]").forEach(b=>b.onclick=()=>guard(b,async()=>{
    if(!confirm("Archive this product? Its history is kept."))return;
    await runTx(async t=>t.update(doc(db,"products",b.dataset.a),{archived:true,updatedAt:serverTimestamp()}));
    await load();prodTable();toast("Product archived")}));
}
// ---- product detail page
const openProduct=async id=>{cur=id;await go("product")};
const fmtDate=t=>t?t.toDate().toLocaleDateString("en-NG"):"—";
const fmtTime=t=>t?t.toDate().toLocaleString("en-NG"):"";
function preselect(p,pre){ // fills a Stock in / Stock out product picker
  $(pre+"_p").value=p.id;$(pre+"_s").value=`${p.name} (${p.sku})`;$(pre+"_i").textContent=`In stock: ${p.stock} ${p.unit}`;packSel(pre+"_u",p)}

async function prodDetail(){
  const p=prodOf(cur);
  if(!p){$("product").innerHTML='<p class="empty">Product not found. It may have been archived.</p>';return}
  $("title").textContent=p.name;
  const win=windowDays(p),bs=B.filter(b=>b.productId===p.id).sort((a,b)=>(b.receivedAt?.seconds??0)-(a.receivedAt?.seconds??0));
  const lv=bs.filter(b=>b.qtyRemaining>0&&b.expiry);
  const expQty=lv.filter(b=>daysTo(b)<0).reduce((s,b)=>s+b.qtyRemaining,0);
  const soonQty=lv.filter(b=>daysTo(b)>=0&&daysTo(b)<=win).reduce((s,b)=>s+b.qtyRemaining,0);
  const next=lv.filter(b=>daysTo(b)>=0).sort((a,b)=>a.expiry.seconds-b.expiry.seconds)[0];
  const margin=p.price>0?((p.price-p.cost)/p.price*100):null;
  const missing=incompleteProductFields(p);
  const incompleteTag=missing.length?`<span class="tag t-warn" title="Missing: ${esc(missing.join(", "))}">Incomplete</span>`:"";
  const st=(l,v,sub,t="b",c="")=>`<div class="stat ${t} ${c}"><small>${l}</small><b>${v}</b><em>${sub||"&nbsp;"}</em></div>`;
  const status=isOut(p)?'<span class="tag t-bad">Out of stock</span>':isLow(p)?'<span class="tag t-warn">Low stock</span>':'<span class="tag t-ok">In stock</span>';
  const packs=packsOf(p).slice(1);
  const bst=b=>{if(!(b.qtyRemaining>0))return'<span class="tag t-ok">Used up</span>';if(!b.expiry)return"No expiry";
    const d=daysTo(b);return`<span class="tag ${d<0?"t-bad":d<=win?"t-warn":"t-ok"}">${d<0?"Expired":d<=win?d+" days left":"OK"}</span>`};
  const bn={};B.forEach(b=>bn[b.id]=b.batchNo);

  $("product").innerHTML=`
  <div class="pd-top"><button class="btn ghost" id="pd_back">← Back to products</button>${incompleteTag}<span class="sp"></span>
    ${canFeature("stockin")?'<button class="btn ghost" id="pd_in">+ Receive stock</button>':""}${canFeature("stockout")?'<button class="btn ghost" id="pd_out">Stock out</button>':""}
    ${canFeature("products")?'<button class="btn" id="pd_edit">Edit product</button>':""}</div>
  <div class="stats">
    ${st("In stock",`${p.stock} ${esc(p.unit)}`,status,"p")}
    ${st("Cost price",naira(p.cost),"per "+esc(p.unit))}
    ${st("Retail price",p.price>0?naira(p.price)+cpy(p.price):"Not set","per "+esc(p.unit),"p")}
    ${st("Wholesale price",p.wholesalePrice>0?naira(p.wholesalePrice)+cpy(p.wholesalePrice):"Not set","per "+esc(p.unit),"p")}
    ${st("Gross margin",margin==null?"—":margin.toFixed(1)+"%","profit ÷ price")}
    ${st("Stock cost value",naira(p.stock*p.cost),"what this stock cost")}
    ${st("Stock retail value",naira(p.stock*p.price),"at current price","p")}
    ${st("Next expiry",next?fmtDate(next.expiry):"—",next?daysTo(next)+" days away":"No dated batches","b",next&&daysTo(next)<=win?"warn":"")}
    ${st("Expired / expiring soon",`${expQty} / ${soonQty}`,esc(p.unit)+" in those batches","b",expQty?"bad":soonQty?"warn":"")}
  </div>
  <div class="card"><dl class="pd-info">
    <div><dt>SKU</dt><dd>${esc(p.sku)||"—"}</dd></div>
    <div><dt>Barcode</dt><dd>${esc(p.barcode)||"—"}</dd></div>
    <div><dt>Category</dt><dd>${esc(productCategory(p))}</dd></div>
    <div><dt>Supplier</dt><dd>${esc(p.supplier)||"—"}</dd></div>
    <div><dt>Base unit</dt><dd>${esc(p.unit)}</dd></div>
    <div><dt>Minimum stock</dt><dd>${minOf(p)} ${esc(p.unit)}</dd></div>
    <div><dt>Expiry reminder</dt><dd>${win/30} month(s) before</dd></div>
    <div><dt>Added</dt><dd>${fmtDate(p.createdAt)}</dd></div>
    <div><dt>Last updated</dt><dd>${fmtDate(p.updatedAt)}</dd></div>
  </dl></div>
  ${packs.length?`<div class="card tbl"><h4>PACKS AND PACK PRICES</h4><table><tr><th>Pack</th><th>Contains</th><th>Cost</th><th>Retail price</th><th>Wholesale price</th></tr>${packs.map(x=>`<tr><td>${esc(x.name)}</td><td>${x.qty} ${esc(p.unit)}</td><td>${naira(p.cost*x.qty)}</td><td>${x.price!=null?naira(x.price)+cpy(x.price):"Not set"}</td><td>${x.wholesale!=null?naira(x.wholesale)+cpy(x.wholesale):"Not set"}</td></tr>`).join("")}</table></div>`:""}
  <div class="card tbl"><h4>BATCHES</h4>${bs.length?`<table><tr><th>Batch</th><th>Received</th><th>Qty received</th><th>Remaining</th><th>Unit cost</th><th>Expiry</th><th>Status</th><th>Reference</th><th>By</th></tr>${bs.map(b=>`<tr><td>${esc(b.batchNo)}</td><td>${fmtDate(b.receivedAt)}</td><td>${b.qtyReceived}</td><td>${b.qtyRemaining}</td><td>${naira(b.unitCost)}</td><td>${fmtDate(b.expiry)}</td><td>${bst(b)}</td><td>${esc(b.ref||"—")}</td><td>${esc(b.by||"")}</td></tr>`).join("")}</table>`:'<p class="empty">No batches yet.</p>'}</div>
  <div class="card tbl" id="pd_moves"><h4>MOVEMENT HISTORY</h4><p class="empty">Loading…</p></div>
  ${canFeature("products")?'<div class="card tbl" id="pd_prices"><h4>PRICE HISTORY</h4><p class="empty">Loading…</p></div>':""}`;

  $("pd_back").onclick=()=>go("products");
  $("pd_in").onclick=async()=>{await go("stockin");setMode("batch");preselect(p,"in");$("in_q").focus()};
  $("pd_out").onclick=async()=>{await go("stockout");preselect(p,"out");$("out_q").focus()};
  $("pd_edit")?.addEventListener("click",()=>edit(p.id));

  // history (equality filter only, so no composite index is needed; sorted here)
  try{
    const m=await getDocs(query(collection(db,"movements"),where("productId","==",p.id)));
    if(cur!==p.id)return;
    const rows=m.docs.map(d=>d.data()).sort((a,b)=>(b.at?.seconds??0)-(a.at?.seconds??0));
    $("pd_moves").innerHTML=`<h4>MOVEMENT HISTORY</h4>`+(rows.length?`<table><tr><th>When</th><th>Reason</th><th>Qty</th><th>Batch</th><th>Note</th><th>By</th></tr>${rows.map(x=>`<tr><td>${fmtTime(x.at)}</td><td>${esc(x.reason)}</td><td class="${x.qty>0?"pos":"neg"}">${x.qty>0?"+":""}${x.qty}</td><td>${esc(bn[x.batchId]||"—")}</td><td>${esc(x.note||"")}</td><td>${esc(x.by)}</td></tr>`).join("")}</table>`:'<p class="empty">No movements yet.</p>');
  }catch(e){console.error(e);$("pd_moves").innerHTML='<h4>MOVEMENT HISTORY</h4><p class="empty">Could not load history.</p>'}
  if(canFeature("products"))try{
    const c=await getDocs(query(collection(db,"priceChanges"),where("productId","==",p.id)));
    if(cur!==p.id)return;
    const rows=c.docs.map(d=>d.data()).sort((a,b)=>(b.at?.seconds??0)-(a.at?.seconds??0));
    $("pd_prices").innerHTML=`<h4>PRICE HISTORY</h4>`+(rows.length?`<table><tr><th>When</th><th>Old price</th><th>New price</th><th>By</th></tr>${rows.map(x=>`<tr><td>${fmtTime(x.at)}</td><td>${naira(x.oldPrice)}</td><td>${naira(x.newPrice)}</td><td>${esc(x.by)}</td></tr>`).join("")}</table>`:'<p class="empty">No price changes recorded.</p>');
  }catch(e){console.error(e);$("pd_prices").innerHTML='<h4>PRICE HISTORY</h4><p class="empty">Could not load price history.</p>'}
}

$("pSearch").oninput=prodTable;
document.querySelectorAll("#pChips button").forEach(b=>b.onclick=()=>{pf=b.dataset.f;prodTable()});
const F={name:"p_name",sku:"p_sku",barcode:"p_barcode",category:"p_category",supplier:"p_supplier",unit:"p_unit"};
// auto-generated SKU, e.g. DR-K7M2QX (unique among current products)
const genSku=()=>{const A="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";let s;
  do{s="DR-"+Array.from({length:6},()=>A[Math.floor(Math.random()*A.length)]).join("")}while(PA.some(p=>p.sku===s));return s};
$("p_gen").onclick=()=>{$("p_sku").value=genSku()};

// pack rows on the product form
function addPackRow(name="",qty="",pr="",wh=""){const d=document.createElement("div");d.className="packrow";
  d.innerHTML=`<input class="pk_n" placeholder="Pack name, e.g. Carton" value="${esc(name)}"><input class="pk_q" type="number" min="0" step="any" placeholder="Base units inside" value="${esc(qty)}"><input class="pk_p" type="number" min="0" step="0.01" placeholder="Retail ₦ (optional)" value="${esc(pr)}"><input class="pk_w" type="number" min="0" step="0.01" placeholder="Wholesale ₦ (optional)" value="${esc(wh)}"><button type="button" class="btn ghost sm pk_x">Remove</button>`;
  $("packRows").append(d)}
function readPacks(strict=true){
  return [...document.querySelectorAll("#packRows .packrow")].map(r=>{
    const n=r.querySelector(".pk_n").value.trim(),raw=r.querySelector(".pk_q").value,q=parseFloat(raw);
    if(!n&&!raw)return null;
    if(!n||!(q>0)){if(strict)throw new Error("Each pack needs a name and a quantity above zero.");return null}
    const pr=r.querySelector(".pk_p").value,wh=r.querySelector(".pk_w").value;
    if((pr!==""&&!(parseFloat(pr)>=0))||(wh!==""&&!(parseFloat(wh)>=0))){if(strict)throw new Error("Pack prices cannot be negative.");return null}
    return{name:n,qty:q,...(pr!==""?{price:parseFloat(pr)}:{}),...(wh!==""?{wholesale:parseFloat(wh)}:{})}}).filter(Boolean)}
function readDiscount(typeId,valueId,label){
  const type=$(typeId).value,raw=$(valueId).value;
  if(!type){if(raw!=="")throw new Error(`Choose a discount type for the ${label}, or clear its value.`);return{discountType:"",discountValue:null}}
  const value=Number(raw);
  if(raw===""||!Number.isFinite(value)||value<0)throw new Error(`Enter a valid ${label} discount value.`);
  if(type==="percent"&&value>100)throw new Error(`${label} percentage discount cannot be more than 100%.`);
  return{discountType:type,discountValue:value}
}
function refreshNs(){const keep=$("ns_u").value;
  const ps=[{name:$("p_unit").value.trim()||"Base unit",qty:1},...readPacks(false)];
  $("ns_u").innerHTML=ps.map((x,i)=>`<option value="${i}">${esc(x.name)}${x.qty>1?` (${x.qty})`:""}</option>`).join("");
  if(keep&&ps[+keep])$("ns_u").value=keep}
$("addPack").onclick=()=>{addPackRow();refreshNs();updateAutomaticProductPricing()};
$("packRows").addEventListener("input",refreshNs);
$("packRows").addEventListener("click",e=>{if(e.target.closest(".pk_x")){e.target.closest(".packrow").remove();refreshNs();updateAutomaticProductPricing()}});
$("p_unit").addEventListener("input",refreshNs);

// new mode shows opening-stock fields; edit mode shows cost price instead
function setEdit(on){$("initStock").hidden=on;$("p_cost_l").hidden=!on;$("p_autoPrice").closest("label").hidden=on;if(on)$("p_autoPrice").checked=false;$("pSave").textContent=on?"Save changes":"Save product & stock in";updateAutomaticProductPricing()}
async function edit(id){await go("stockin");setMode("new");const p=P.find(x=>x.id===id);if(!p)return;
  $("pForm").reset();$("packRows").innerHTML="";setEdit(true);$("p_id").value=id;
  fillCats(p.category,p.category);
  for(const k in F)$(F[k]).value=p[k]??"";
  $("p_discountType").value=p.discountType||"";$("p_discountValue").value=p.discountValue??"";
  $("p_cost").value=p.cost??"";$("p_price").value=p.price||"";$("p_wprice").value=p.wholesalePrice||"";
  packsOf(p).slice(1).forEach(x=>addPackRow(x.name,x.qty,x.price??"",x.wholesale??""));refreshNs();scrollTo(0,0)}
$("pReset").onclick=()=>{$("pForm").reset();$("packRows").innerHTML="";$("p_id").value="";setEdit(false);fillCats("");refreshNs()};
setEdit(false);refreshNs();
$("p_autoPrice").addEventListener("change",updateAutomaticProductPricing);
["p_category","p_unit","ns_c","ns_q","ns_x","ns_u"].forEach(id=>$(id).addEventListener("input",updateAutomaticProductPricing));
["p_category","ns_u"].forEach(id=>$(id).addEventListener("change",updateAutomaticProductPricing));
$("packRows").addEventListener("input",updateAutomaticProductPricing);

$("pForm").onsubmit=e=>{e.preventDefault();guard($("pSave"),async()=>{
  const id=$("p_id").value,d={};
  for(const k in F)d[k]=$(F[k]).value.trim();
  if(!d.category)throw new Error("Choose a category. Add categories in Branches & settings.");
  if(!d.sku)d.sku=genSku();
  if(PA.some(p=>p.sku===d.sku&&p.id!==id))throw new Error("That SKU already exists.");
  if(d.barcode&&PA.some(p=>p.barcode===d.barcode&&p.id!==id))throw new Error("That barcode already exists.");
  const packs=readPacks(true);
  const old=id?prodOf(id):null;
  // keep any saved pack prices when the pack name and size are unchanged
  const automatic=$("p_autoPrice").checked?automaticProductPricing():null;
  d.packs=automatic?automatic.packs:packs;
  const rp=automatic?String(automatic.price):$("p_price").value,wp=automatic?(automatic.wholesalePrice==null?"":String(automatic.wholesalePrice)):$("p_wprice").value;
  d.price=rp===""?0:parseFloat(rp);if(wp!=="")d.wholesalePrice=parseFloat(wp);
  if(!(d.price>=0)||(wp!==""&&!(d.wholesalePrice>=0)))throw new Error("Prices cannot be negative.");
  Object.assign(d,readDiscount("p_discountType","p_discountValue","product"));
  if(id){d.cost=parseFloat($("p_cost").value)||0;
    await runTx(async t=>{t.update(doc(db,"products",id),{...d,updatedAt:serverTimestamp()});
      if(old&&(old.price||0)!==d.price)t.set(doc(collection(db,"priceChanges")),{productId:id,oldPrice:old.price||0,newPrice:d.price,by:user.email,at:nowTs()})});
    $("pReset").click();await go("products");toast("Product saved");return}
  // new product: optional opening stock, saved in one atomic transaction
  const q=num("ns_q");
  if(q<0)throw new Error("Quantity cannot be negative.");
  if(q>0){if(!$("ns_b").value.trim())throw new Error("Enter a batch number for the opening stock.");
    if($("ns_c").value==="")throw new Error("Enter the unit cost for the opening stock.")}
  const pk=[{name:d.unit,qty:1},...d.packs][+$("ns_u").value||0]||{qty:1};
  const units=r6(q*pk.qty);
  const unitCost=units>0?(num("ns_c")*q+num("ns_x"))/units:0;
  d.cost=automatic?automatic.cost:Math.round(unitCost*100)/100;
  const pref=doc(collection(db,"products"));
  await runTx(async t=>{
    t.set(pref,{...d,minStock:5,stock:units,archived:false,createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
    if(units>0){const bref=doc(collection(db,"batches"));
      t.set(bref,{productId:pref.id,batchNo:$("ns_b").value.trim(),qtyReceived:units,qtyRemaining:units,unitCost,
        expiry:$("ns_e").value?Timestamp.fromDate(new Date($("ns_e").value)):null,ref:$("ns_ref").value,receivedAt:nowTs(),by:user.email});
      t.set(doc(collection(db,"movements")),{productId:pref.id,batchId:bref.id,qty:units,reason:"Stock in",note:$("ns_n").value,ref:$("ns_ref").value,by:user.email,at:nowTs()})}
  });
  $("pReset").click();await load();$("p_name").focus();
  toast(units>0?"Product saved and stocked in":"Product saved")})};

// ---- product search picker (Stock in, Stock out, Pricing)
function picker(sid,hid,rid,iid,onPick,onClear){
  const s=$(sid),h=$(hid),r=$(rid),i=$(iid);
  const hit=q=>{q=q.trim().toLowerCase();return(q?P.filter(p=>[p.name,p.sku,p.barcode,productCategory(p)].join(" ").toLowerCase().includes(q)):P).slice(0,8)};
  const choose=p=>{h.value=p.id;s.value=`${p.name} (${p.sku})`;r.hidden=true;
    i.textContent=`In stock: ${p.stock} ${p.unit}`;onPick?.(p)};
  const clear=()=>{h.value="";i.textContent="";r.hidden=true;onClear?.()};
  const draw=()=>{const m=hit(s.value);
    r.innerHTML=m.length?m.map(p=>`<button type="button" data-id="${p.id}"><b>${esc(p.name)}</b><small>${esc(p.sku)}${p.barcode?" · "+esc(p.barcode):""} · ${p.stock} ${esc(p.unit)}</small></button>`).join(""):'<p class="empty">No matching product.</p>';
    r.hidden=false};
  s.oninput=()=>{const had=h.value;h.value="";i.textContent="";if(had)onClear?.();draw()};
  s.onfocus=()=>{if(!h.value)draw()};
  s.onblur=()=>setTimeout(()=>{r.hidden=true},120);
  // Enter (e.g. from a barcode scanner) picks an exact SKU/barcode match, or the only result
  s.onkeydown=ev=>{if(ev.key!=="Enter")return;ev.preventDefault();const q=s.value.trim().toLowerCase();if(!q)return;
    const ex=P.find(p=>[p.sku,p.barcode].some(v=>v&&String(v).toLowerCase()===q)),m=hit(q);
    const p=ex||(m.length===1?m[0]:null);if(p)choose(p)};
  r.onmousedown=ev=>{const b=ev.target.closest("button");if(!b)return;ev.preventDefault();choose(P.find(p=>p.id===b.dataset.id))};
  s.form.addEventListener("reset",()=>setTimeout(clear));
}
packSel("in_u",null);packSel("out_u",null);
picker("in_s","in_p","in_res","in_i",p=>{packSel("in_u",p);$("inImportBarcode").value=""},()=>{packSel("in_u",null);$("inImportBarcode").value=""});
picker("out_s","out_p","out_res","out_i",p=>packSel("out_u",p),()=>packSel("out_u",null));

let importedStockRows=[],importedStockColumns=[],selectedImportColumns=new Set();
function renderStockImport(){
  const box=$("inImportRows");
  const cols=$("inImportColumns");
  cols.innerHTML=importedStockColumns.map(c=>`<div class="import-col"><label><input type="checkbox" data-import-column="${c.index}" ${selectedImportColumns.has(c.index)?"checked":""} ${c.target==="barcode"?"disabled":""}><span>${esc(c.label)}</span>${c.target?`<small>→ ${esc(c.targetLabel)}</small>`:"<small>not mapped</small>"}</label></div>`).join("");
  $("inImportSearchLabel").hidden=!importedStockRows.length;
  $("inImportBatch").hidden=!importedStockRows.length;
  const category=$("inImportCategory"),keep=category.value;
  category.innerHTML=`<option value="${MISC_CATEGORY}">${MISC_CATEGORY}</option>`+[...$("p_category").options].filter(o=>o.value&&o.value!==MISC_CATEGORY).map(o=>`<option value="${esc(o.value)}">${esc(o.textContent)}</option>`).join("");
  if(keep&&[...category.options].some(o=>o.value===keep))category.value=keep;
  if(!importedStockRows.length){box.innerHTML="";return}
  const query=$("inImportSearch").value.trim().toLowerCase();
  const visible=importedStockRows.map((r,i)=>({...r,index:i})).filter(r=>!query||r.values.some(v=>String(v??"").toLowerCase().includes(query)));
  const packCols=importedStockColumns.filter(c=>c.target.startsWith("pack:")&&selectedImportColumns.has(c.index));
  box.innerHTML=`<table><thead><tr><th>Add / replace</th><th>Item</th><th>Barcode</th><th>Opening qty</th><th>Unit cost</th>${packCols.map(c=>`<th>${esc(c.label)} / units per pack (optional)</th>`).join("")}<th>Status</th><th></th></tr></thead><tbody>${visible.slice(0,200).map(r=>{
    const matches=importedProductMatches(r),exists=matches.length===1?matches[0]:null,ambiguous=matches.length>1;
    return`<tr><td><input type="checkbox" data-import-select="${r.index}" ${r.selected?"checked":""} ${r.error||ambiguous?"disabled":""}></td><td>${esc(r.item)}</td><td>${esc(r.barcode||"—")}</td><td>${exists?"Kept":`<input type="number" min="0" step="any" data-import-qty="${r.index}" value="${esc(r.batchQty)}" aria-label="Opening quantity for ${esc(r.item)}">`}</td><td><input type="number" min="0" step="0.01" data-import-cost="${r.index}" value="${esc(r.batchCost)}" aria-label="Unit cost for ${esc(r.item)}"></td>${packCols.map(c=>`<td>${esc(r.values[c.index]??"—")}<input type="number" min="0" step="any" data-import-pack-row="${r.index}" data-import-pack-col="${c.index}" value="${esc(r.packQuantities?.[c.index]??"")}" placeholder="Optional; blank skips pack"></td>`).join("")}<td>${esc(r.error||(ambiguous?"Multiple matches — resolve before replacing":exists?"Existing — details will be replaced; stock kept":"Ready"))}</td><td>${r.error||ambiguous?"":`<button type="button" class="btn ghost sm" data-import-row="${r.index}">Use</button>`}</td></tr>`
  }).join("")}</tbody></table>
    <small class="hint">Showing ${Math.min(visible.length,200)} of ${visible.length} matching rows (${importedStockRows.length} total). Search to narrow the list.</small>`
  $("inImportSelectionCount").textContent=`${importedStockRows.filter(r=>r.selected).length} selected. Add all selected products at once.`;
}
const importHeaderKey=s=>String(s??"").toLowerCase().replace(/[^a-z0-9]/g,"");
function importColumnTarget(header){
  const k=importHeaderKey(header);
  if(["item","items","product","products","name","itemname","productname"].includes(k))return["name","Product name"];
  if(k==="barcode"||k==="barcodes")return["barcode","Barcode"];
  if(k==="sku"||k==="itemcode"||k==="productcode")return["sku","SKU"];
  if(k==="category"||k==="productcategory")return["category","Category"];
  if(k==="supplier"||k==="vendor")return["supplier","Supplier"];
  if(["unit","baseunit","smallestunit"].includes(k))return["unit","Base unit"];
  if(k.includes("wholesale"))return["wholesale","Wholesale price"];
  if(k.includes("retail"))return["retail","Retail price"];
  if(["stock","quantity","qty","openingstock"].includes(k))return["stock","Opening stock quantity"];
  if(/^(package|pack)\d*price$/.test(k))return["pack:"+k.replace(/price$/,""),"Pack selling price"];
  if(["cost","costprice","unitcost","packprice","packcost","purchaseprice","priceperpack"].includes(k))return["cost","Purchase cost"];
  return null;
}
function parseStockImportRows(rows){
  if(!rows.length)throw new Error("The selected file has no rows.");
  const headerRow=rows.slice(0,30).findIndex(row=>{
    const keys=(row||[]).map(importHeaderKey);
    return keys.some(k=>["item","items","product","products","itemname","productname","name"].includes(k))&&
      keys.some(k=>k==="barcode"||k.includes("price")||k==="stock");
  });
  if(headerRow<0)throw new Error("Could not find a header row with an item name and barcode, price or stock column.");
  importedStockColumns=(rows[headerRow]||[]).map((v,index)=>{
    const label=String(v??"").trim()||`Column ${index+1}`,target=importColumnTarget(label);
    return{index,label,target:target?.[0]||"",targetLabel:target?.[1]||""}
  });
  selectedImportColumns=new Set(importedStockColumns.filter(c=>c.target).map(c=>c.index));
  const nameCol=importedStockColumns.find(c=>c.target==="name");
  const barcodeCol=importedStockColumns.find(c=>c.target==="barcode");
  const stockCol=importedStockColumns.find(c=>c.target==="stock");
  const costCol=importedStockColumns.find(c=>c.target==="cost");
  if(!nameCol)throw new Error("The header row must contain an Item or Product column.");
  return rows.slice(headerRow+1).map((values,i)=>{
    const item=String(values?.[nameCol.index]??"").trim();
    const barcode=barcodeCol?String(values?.[barcodeCol.index]??"").trim():"";
    if(!(values||[]).some(v=>String(v??"").trim()))return null;
    const qty=stockCol&&selectedImportColumns.has(stockCol.index)?importedNumber(values?.[stockCol.index]):null;
    const cost=costCol&&selectedImportColumns.has(costCol.index)?importedNumber(values?.[costCol.index]):null;
    return{item,barcode,values:values||[],sourceRow:headerRow+i+2,batchQty:qty!==null&&qty>=0?qty:0,batchCost:cost!==null&&cost>=0?cost:"",packQuantities:{},selected:false,error:item?"":`Row ${headerRow+i+2}: missing item`}
  }).filter(Boolean);
}
let xlsxLoad;
function loadXlsx(){
  if(window.XLSX)return Promise.resolve(window.XLSX);
  if(!xlsxLoad)xlsxLoad=new Promise((resolve,reject)=>{
    const script=document.createElement("script");script.src="https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
    script.onload=()=>window.XLSX?resolve(window.XLSX):(xlsxLoad=null,reject(new Error("Excel reader did not load.")));
    script.onerror=()=>{xlsxLoad=null;reject(new Error("Could not load the Excel reader. Check your internet connection and try again."))};
    document.head.append(script);
  });
  return xlsxLoad
}
$("inImportFile").addEventListener("change",async()=>{
  const file=$("inImportFile").files[0];if(!file)return;
  $("inImportStatus").textContent="Reading file…";
  try{
    const XLSX=await loadXlsx(),workbook=XLSX.read(await file.arrayBuffer(),{type:"array"});
    const sheet=workbook.Sheets[workbook.SheetNames[0]];
    if(!sheet)throw new Error("The selected workbook has no worksheets.");
    importedStockRows=parseStockImportRows(XLSX.utils.sheet_to_json(sheet,{header:1,raw:false,defval:""}));
    if(!importedStockRows.some(r=>!r.error))throw new Error("No usable rows found. Include item and pack price columns.");
    renderStockImport();
    $("inImportStatus").textContent=`Loaded ${importedStockRows.length} row${importedStockRows.length===1?"":"s"} and found ${importedStockColumns.length} columns. Select columns, then select rows or use Select all valid products to process the list together.`;
  }catch(err){
    importedStockRows=[];importedStockColumns=[];selectedImportColumns.clear();renderStockImport();
    $("inImportStatus").textContent=err.message||"Could not read this file.";
    toast($("inImportStatus").textContent,true);
  }
});
$("inImportColumns").addEventListener("change",e=>{
  const input=e.target.closest("[data-import-column]");if(!input)return;
  const index=Number(input.dataset.importColumn);
  if(input.checked)selectedImportColumns.add(index);else selectedImportColumns.delete(index);
  const column=importedStockColumns.find(c=>c.index===index);
  if(column?.target==="stock"||column?.target==="cost"){
    importedStockRows.forEach(row=>{
      const raw=input.checked?importedNumber(row.values[index]):null;
      if(column.target==="stock")row.batchQty=raw!==null&&Number.isFinite(raw)&&raw>=0?raw:0;
      else row.batchCost=raw!==null&&Number.isFinite(raw)&&raw>=0?raw:"";
    });
  }
  renderStockImport();
});
$("inImportSearch").addEventListener("input",renderStockImport);
function importedValue(row,target){
  const col=importedStockColumns.find(c=>c.target===target&&selectedImportColumns.has(c.index));
  return col?String(row.values[col.index]??"").trim():"";
}
function importedNumber(raw){
  const cleaned=String(raw??"").replace(/NGN/gi,"").replace(/[₦$,\s]/g,"");
  return cleaned===""?null:Number(cleaned)
}
function importedProductMatches(row){
  const barcode=String(row.values[importedStockColumns.find(c=>c.target==="barcode")?.index]??"").trim().toLowerCase();
  const name=String(row.values[importedStockColumns.find(c=>c.target==="name")?.index]??"").trim().toLowerCase();
  return PA.filter(p=>(barcode&&String(p.barcode||"").trim().toLowerCase()===barcode)||
    (name&&String(p.name||"").trim().toLowerCase()===name))
}
$("inImportRows").addEventListener("change",e=>{
  const checkbox=e.target.closest("[data-import-select]");if(!checkbox)return;
  importedStockRows[Number(checkbox.dataset.importSelect)].selected=checkbox.checked;
  $("inImportSelectionCount").textContent=`${importedStockRows.filter(r=>r.selected).length} selected. Add all selected products at once.`;
});
$("inImportRows").addEventListener("input",e=>{
  const quantity=e.target.closest("[data-import-qty]"),cost=e.target.closest("[data-import-cost]");
  if(quantity)importedStockRows[Number(quantity.dataset.importQty)].batchQty=quantity.value;
  if(cost)importedStockRows[Number(cost.dataset.importCost)].batchCost=cost.value;
  const packRow=e.target.closest("[data-import-pack-row]");
  if(packRow){
    const row=importedStockRows[Number(packRow.dataset.importPackRow)];
    row.packQuantities[Number(packRow.dataset.importPackCol)]=packRow.value;
  }
});
$("inImportSelectAll").onclick=()=>{
  importedStockRows.forEach(row=>row.selected=!row.error&&importedProductMatches(row).length<=1);
  renderStockImport();
};
$("inImportClearSelection").onclick=()=>{importedStockRows.forEach(r=>r.selected=false);renderStockImport()};
$("inImportBatchAdd").onclick=()=>guard($("inImportBatchAdd"),async()=>{
  const rows=importedStockRows.filter(r=>r.selected);
  if(!rows.length)throw new Error("Select at least one product.");
  const defaultCategory=$("inImportCategory").value,defaultUnit=$("inImportUnit").value.trim(),batchNo=$("inImportBatchNo").value.trim()||"001";
  const seenNames=new Set(),seenBarcodes=new Set(),seenSkus=new Set(),seenProducts=new Set();
  let skippedPackPrices=0;
  const prepared=rows.map(row=>{
    const matches=importedProductMatches(row);
    if(matches.length>1)throw new Error(`Row ${row.sourceRow} (${row.item}) matches more than one saved product. Resolve the name or barcode before importing.`);
    const existing=matches[0]||null,name=importedValue(row,"name");
    if(!name)throw new Error(`Row ${row.sourceRow}: select the Item column before batch adding.`);
    if(existing&&seenProducts.has(existing.id))throw new Error(`${existing.name} appears more than once in this selection.`);
    const barcode=importedValue(row,"barcode")||existing?.barcode||"";
    let sku=importedValue(row,"sku")||existing?.sku||"";
    if(!sku){do{sku=genSku()}while(seenSkus.has(sku.toLowerCase()))}
    const qtyRaw=String(row.batchQty??"").trim(),qty=existing?0:qtyRaw===""?0:importedNumber(qtyRaw);
    const cost=row.batchCost===""?null:importedNumber(row.batchCost);
    if(!existing&&(qty===null||!Number.isFinite(qty)||qty<0))throw new Error(`Row ${row.sourceRow}: opening quantity must be zero or greater.`);
    if(cost!==null&&(!Number.isFinite(cost)||cost<0))throw new Error(`Row ${row.sourceRow} (${name}): unit cost must be zero or greater.`);
    const normalizedName=name.toLowerCase(),normalizedBarcode=barcode.toLowerCase(),normalizedSku=sku.toLowerCase();
    if(PA.some(p=>p.id!==existing?.id&&String(p.name||"").trim().toLowerCase()===normalizedName))throw new Error(`${name} already exists but did not match uniquely. Check its barcode.`);
    if(barcode&&PA.some(p=>p.id!==existing?.id&&String(p.barcode||"").trim().toLowerCase()===normalizedBarcode))throw new Error(`Barcode ${barcode} is already assigned to another product.`);
    if(PA.some(p=>p.id!==existing?.id&&String(p.sku||"").trim().toLowerCase()===normalizedSku)||seenSkus.has(normalizedSku))throw new Error(`SKU ${sku} is already in use.`);
    if(seenNames.has(normalizedName))throw new Error(`${name} appears more than once in this selection.`);
    if(barcode&&seenBarcodes.has(normalizedBarcode))throw new Error(`Barcode ${barcode} appears more than once in this selection.`);
    seenNames.add(normalizedName);if(existing)seenProducts.add(existing.id);if(barcode)seenBarcodes.add(normalizedBarcode);seenSkus.add(normalizedSku);
    const packs=importedStockColumns.filter(c=>c.target.startsWith("pack:")&&selectedImportColumns.has(c.index)).flatMap(c=>{
      const price=importedNumber(row.values[c.index]);if(price===null)return[];
      if(!Number.isFinite(price)||price<0)throw new Error(`Row ${row.sourceRow}: pack price must be zero or greater.`);
      const packQtyRaw=String(row.packQuantities[c.index]??"").trim();
      if(!packQtyRaw){skippedPackPrices++;return[]}
      const packQty=Number(packQtyRaw);
      if(!Number.isFinite(packQty)||!(packQty>0))throw new Error(`Enter a valid base-unit quantity for ${c.label} on ${name}, or leave it blank to skip that pack price.`);
      const n=(c.target.match(/\d+/)||[])[0]||"1";
      return[{name:`Package ${n}`,qty:packQty,price}]
    });
    const retail=importedNumber(importedValue(row,"retail")),wholesale=importedNumber(importedValue(row,"wholesale"));
    if(retail!==null&&(!Number.isFinite(retail)||retail<0)||wholesale!==null&&(!Number.isFinite(wholesale)||wholesale<0))throw new Error(`Row ${row.sourceRow}: retail and wholesale prices must be zero or greater.`);
    const rowCategory=importedValue(row,"category").trim();
    const category=C.find(c=>c.name.toLowerCase()===rowCategory.toLowerCase())?.name||defaultCategory||existing?.category||MISC_CATEGORY;
    const unit=importedValue(row,"unit").trim()||defaultUnit||existing?.unit||"";
    const supplier=importedValue(row,"supplier").trim()||existing?.supplier||"";
    const pref=existing?doc(db,"products",existing.id):doc(collection(db,"products")),units=r6(qty),unitCost=cost??(existing?.cost||0);
    const data={name,sku,barcode,category,supplier,unit,updatedAt:serverTimestamp()};
    if(existing){
      if(cost!==null)data.cost=Math.round(unitCost*100)/100;
      if(retail!==null)data.price=retail;
      if(wholesale!==null)data.wholesalePrice=wholesale;
      if(packs.length)data.packs=packs;
    }else{
      Object.assign(data,{packs,price:retail??0,cost:Math.round(unitCost*100)/100,minStock:5,stock:units,archived:false,createdAt:serverTimestamp()});
      if(wholesale!==null)data.wholesalePrice=wholesale;
    }
    return{row,pref,data,existing,qty:units,unitCost}
  });
  const replacements=prepared.filter(item=>item.existing);
  if(replacements.length){
    const names=replacements.slice(0,5).map(item=>item.data.name).join(", ");
    const more=replacements.length>5?` and ${replacements.length-5} more`:"";
    if(!confirm(`Replace details for ${replacements.length} existing product${replacements.length===1?"":"s"} (${names}${more})? Current stock and batch history will be kept.`))return;
  }
  let completed=0;
  try{
    for(let offset=0;offset<prepared.length;offset+=150){
      const chunk=prepared.slice(offset,offset+150);
      await runTx(async t=>{
        for(const item of chunk){
          if(item.existing)t.update(item.pref,item.data);
          else t.set(item.pref,item.data);
          if(!item.existing&&item.qty>0){
            const batchRef=doc(collection(db,"batches"));
            t.set(batchRef,{productId:item.pref.id,batchNo,qtyReceived:item.qty,qtyRemaining:item.qty,unitCost:item.unitCost,
              expiry:$("inImportExpiry").value?Timestamp.fromDate(new Date($("inImportExpiry").value)):null,
              ref:$("inImportRef").value.trim(),receivedAt:nowTs(),by:user.email});
            t.set(doc(collection(db,"movements")),{productId:item.pref.id,batchId:batchRef.id,qty:item.qty,reason:"Stock in",note:"Bulk import",ref:$("inImportRef").value.trim(),by:user.email,at:nowTs()})
          }
        }
      });
      chunk.forEach(item=>item.row.selected=false);
      completed+=chunk.length;
    }
  }catch(err){
    if(completed){await load();renderStockImport();throw new Error(`Imported ${completed} of ${prepared.length} products before the import stopped: ${err.message}`)}
    throw err
  }
  await load();renderStockImport();toast(`Imported ${prepared.length} product${prepared.length===1?"":"s"}; replaced ${replacements.length} existing${skippedPackPrices?`; skipped ${skippedPackPrices} pack price${skippedPackPrices===1?"":"s"} without a quantity`:""}`);
});
$("inImportRows").addEventListener("click",e=>{
  const button=e.target.closest("[data-import-row]");if(!button)return;
  const row=importedStockRows[Number(button.dataset.importRow)];if(!row||row.error)return;
  const barcode=importedStockColumns.find(c=>c.target==="barcode");
  const rowBarcode=barcode?String(row.values[barcode.index]??"").trim():"";
  const match=PA.filter(p=>(rowBarcode&&p.barcode&&String(p.barcode).trim()===rowBarcode)||
    [p.name,p.sku].some(v=>v&&String(v).trim().toLowerCase()===row.item.toLowerCase()));
  if(match.length===1){
    const p=match[0];
    if(rowBarcode&&p.barcode&&String(p.barcode).trim()!==rowBarcode){
      toast(`Barcode on the spreadsheet conflicts with the saved barcode for ${p.name}.`,true);return
    }
    $("in_q").value="";$("in_c").value="";$("in_x").value="0";$("in_ref").value="";
    $("in_b").value="";$("in_e").value="";$("in_n").value="";
    setMode("batch");$("in_p").value=p.id;$("in_s").value=`${p.name} (${p.sku})`;
    $("inImportBarcode").value=rowBarcode;
    $("in_i").textContent=`In stock: ${p.stock} ${p.unit}`;packSel("in_u",p);
    const cost=importedNumber(importedValue(row,"cost"));if(cost!==null&&cost>=0)$("in_c").value=cost;
    $("in_q").focus();$("inForm").scrollIntoView({behavior:"smooth",block:"start"});return;
  }
  if(match.length>1){toast("More than one product matches this item. Refine the name or barcode before importing.",true);return}
  $("inImportBarcode").value="";
  setMode("new");$("pReset").click();
  const apply=(target,id)=>{const value=importedValue(row,target);if(value)$(id).value=value};
  apply("name","p_name");apply("barcode","p_barcode");apply("sku","p_sku");apply("supplier","p_supplier");apply("unit","p_unit");
  const retail=importedNumber(importedValue(row,"retail"));if(retail!==null&&retail>=0)$("p_price").value=retail;
  const wholesale=importedNumber(importedValue(row,"wholesale"));if(wholesale!==null&&wholesale>=0)$("p_wprice").value=wholesale;
  const stock=importedNumber(importedValue(row,"stock"));if(stock!==null&&stock>=0)$("ns_q").value=stock;
  const cost=importedNumber(importedValue(row,"cost"));if(cost!==null&&cost>=0)$("ns_c").value=cost;
  const category=importedValue(row,"category");
  if(category){
    const option=[...$("p_category").options].find(o=>o.value.toLowerCase()===category.toLowerCase()||o.textContent.trim().toLowerCase()===category.toLowerCase());
    if(option)$("p_category").value=option.value;
  }
  const packCols=importedStockColumns.filter(c=>c.target.startsWith("pack:")&&selectedImportColumns.has(c.index));
  for(const col of packCols){
    const value=importedNumber(row.values[col.index]);if(value===null||value<0)continue;
    const quantityRaw=String(row.packQuantities[col.index]??"").trim();if(!quantityRaw)continue;
    const quantity=Number(quantityRaw);if(!Number.isFinite(quantity)||quantity<=0)throw new Error(`Enter a valid base-unit quantity for ${col.label}, or leave it blank to skip that pack price.`);
    const number=(col.target.match(/\d+/)||[])[0]||String($("packRows").children.length+1);
    addPackRow(`Package ${number}`,quantity,value,"");
  }
  refreshNs();
  $("pForm").scrollIntoView({behavior:"smooth",block:"start"});
  $("p_name").focus();
});

const outHint=()=>{const p=prodOf($("out_p").value);if(!p)return;const pk=packsOf(p)[+$("out_u").value],q=num("out_q"),n=pk?r6(q*pk.qty):0;
  $("out_i").textContent=`In stock: ${p.stock} ${p.unit}`+(q>0&&pk?.qty>1?`. Removing ${n} ${p.unit}`:"")+(n>p.stock?". That is more than you have.":"")};
$("out_u").addEventListener("change",outHint);$("out_q").addEventListener("input",outHint);

// ---- stock in (one atomic transaction: product + batch + movement)
$("inForm").onsubmit=e=>{e.preventDefault();guard($("inForm").querySelector(".btn"),async()=>{
  const pid=$("in_p").value;if(!pid)throw new Error("Choose a product.");if(num("in_q")<=0)throw new Error("Quantity must be greater than zero.");
  const importedBarcode=$("inImportBarcode").value.trim();
  if(importedBarcode&&PA.some(p=>p.id!==pid&&String(p.barcode||"").trim()===importedBarcode))throw new Error("That barcode is already assigned to another product.");
  await runTx(async t=>{
    const pref=doc(db,"products",pid),snap=await t.get(pref),p=snap.data();
    if(importedBarcode&&p.barcode&&String(p.barcode).trim()!==importedBarcode)throw new Error("The spreadsheet barcode conflicts with the saved product barcode.");
    const pk=packsOf(p)[+$("in_u").value];if(!pk)throw new Error("Choose a purchase unit.");
    const units=r6(num("in_q")*pk.qty);
    const unitCost=(num("in_c")*num("in_q")+num("in_x"))/units; // landed cost per base unit
    const newStock=r6(p.stock+units);
    const avg=newStock>0?((p.stock*p.cost)+(units*unitCost))/newStock:unitCost; // weighted average cost
    const bref=doc(collection(db,"batches"));
    t.update(pref,{...(importedBarcode?{barcode:importedBarcode}:{}),stock:increment(units),cost:Math.round(avg*100)/100,updatedAt:serverTimestamp()});
    t.set(bref,{productId:pid,batchNo:$("in_b").value.trim(),qtyReceived:units,qtyRemaining:units,unitCost,
      expiry:$("in_e").value?Timestamp.fromDate(new Date($("in_e").value)):null,ref:$("in_ref").value,receivedAt:nowTs(),by:user.email});
    t.set(doc(collection(db,"movements")),{productId:pid,batchId:bref.id,qty:units,reason:"Stock in",note:$("in_n").value,ref:$("in_ref").value,by:user.email,at:nowTs()});
  });
  $("inForm").reset();await load();toast("Stock received")})};

// ---- stock out: the chosen pack is the unit; deduct from earliest-expiry batches first
$("outForm").onsubmit=e=>{e.preventDefault();guard($("outForm").querySelector(".btn"),async()=>{
  const pid=$("out_p").value,q=num("out_q"),reason=$("out_reason").value,note=$("out_n").value.trim();
  if(!pid)throw new Error("Choose a product.");
  if(q<=0)throw new Error("Quantity must be greater than zero.");
  if(reason!=="Sale"&&!note)throw new Error("Add a note explaining this adjustment.");
  const bs=B.filter(b=>b.productId===pid&&b.qtyRemaining>0).sort((a,b)=>(a.expiry?.seconds??9e12)-(b.expiry?.seconds??9e12));
  await runTx(async t=>{
    const pref=doc(db,"products",pid),p=(await t.get(pref)).data();
    const pk=packsOf(p)[+$("out_u").value];if(!pk)throw new Error("Choose the unit to stock out.");
    const qty=r6(q*pk.qty);
    if(qty>p.stock)throw new Error(`Only ${p.stock} ${p.unit} in stock (you asked for ${qty} ${p.unit}).`);
    let need=qty;const upd=[];
    for(const b of bs){if(need<=0)break;const r=doc(db,"batches",b.id),cur=(await t.get(r)).data(),take=Math.min(need,cur.qtyRemaining);
      if(take>0){upd.push([r,r6(cur.qtyRemaining-take),take,b.id]);need=r6(need-take)}}
    t.update(pref,{stock:increment(-qty),updatedAt:serverTimestamp()});
    const nt=note+(pk.qty>1?`${note?" · ":""}${q} ${pk.name} (${qty} ${p.unit})`:"");
    upd.forEach(([r,left,take,bid])=>{t.update(r,{qtyRemaining:increment(-take)});
      t.set(doc(collection(db,"movements")),{productId:pid,batchId:bid,qty:-take,reason,note:nt,by:user.email,at:nowTs()})});
    if(need>0)t.set(doc(collection(db,"movements")),{productId:pid,batchId:null,qty:-need,reason,note:nt,by:user.email,at:nowTs()});
  });
  $("outForm").reset();await load();toast("Stock out recorded")})};

async function moves(){
  const m=await getDocs(query(collection(db,"movements"),orderBy("at","desc"),limit(500)));
  const mrows=m.docs.filter(d=>!shop||prodOf(d.data().productId)).slice(0,200);
  $("mTable").innerHTML=!mrows.length?'<p class="empty">No movements yet.</p>':"<table><tr><th>Product</th><th>Qty</th><th>Reason</th><th>Note</th><th>By</th><th>When</th></tr>"+mrows.map(d=>{const x=d.data();
    return `<tr><td>${esc(prodOf(x.productId)?.name||"Archived")}</td><td class="${x.qty>0?"pos":"neg"}">${x.qty>0?"+":""}${x.qty}</td><td>${esc(x.reason)}</td><td>${esc(x.note||"")}</td><td>${esc(x.by)}</td><td>${x.at?x.at.toDate().toLocaleString("en-NG"):""}</td></tr>`}).join("")+"</table>"}

// ---- expiry (reminder window comes from each product's category)
function expiry(){
  const rows=live(B).filter(b=>b.expiry).sort((a,b)=>a.expiry.seconds-b.expiry.seconds);
  $("expiry").innerHTML=`<div class="card tbl">${rows.length?"<table><tr><th>Product</th><th>Category</th><th>Batch</th><th>Remaining</th><th>Expiry</th><th>Reminder</th><th>Status</th></tr>"+rows.map(b=>{const d=daysTo(b),w=batchWindow(b),p=prodOf(b.productId);
    return `<tr><td>${esc(p?.name||"Archived")}</td><td>${esc(p?.category||"")}</td><td>${esc(b.batchNo)}</td><td>${b.qtyRemaining}</td><td>${b.expiry.toDate().toLocaleDateString("en-NG")}</td><td>${w/30} mo</td>
    <td><span class="tag ${d<0?"t-bad":d<=w?"t-warn":"t-ok"}">${d<0?"Expired":d<=w?d+" days left":"OK"}</span></td></tr>`}).join("")+"</table>":'<p class="empty">No batches with expiry dates yet.</p>'}</div>`}

// ---- pricing calculator (category rules, product search, pack prices)
picker("pr_s","pr_p","pr_res","pr_i",p=>{$("pr_c").value=p.cost;calc()},()=>calc());
function calc(){
  const p=prodOf($("pr_p").value),m=$("pr_m").value,step=num("pr_r")||1;
  const baseCost=num("pr_c"),cost=baseCost+num("pr_x"),v=num("pr_v"),minM=num("pr_min");
  $("pr_vl").hidden=m==="rule";$("pr_v").required=m!=="rule";
  $("pr_vl").firstChild.textContent=m==="fixed"?"Fixed profit (₦)":m==="markup"?"Markup (%)":"Target gross margin (%)";
  let sp0=0,sw0=null,err="",note="";
  if(m==="rule"){
    if(!p)err="Search and choose a product to use its category rule.";
    else{const mk=ruleMarkup(catOf(p),baseCost);
      if(!mk||mk.retail==null)err=`No retail markup rule matches for the category "${p.category}". Add or fix it in Settings.`;
      else{sp0=cost*(1+mk.retail/100);
        if(mk.wholesale!=null)sw0=cost*(1+mk.wholesale/100);
        note=`Category rule: ${mk.retail}% retail`+(mk.wholesale!=null?`, ${mk.wholesale}% wholesale`:"")+` (${p.category})`}}}
  else if(m==="markup")sp0=cost*(1+v/100);
  else if(m==="fixed")sp0=cost+v;
  else if(v>=100)err="Margin must be below 100%.";else sp0=cost/(1-v/100);
  const roundUp=x=>Math.ceil(x/step-1e-9)*step;
  const sp=roundUp(sp0),profit=sp-cost,margin=sp?profit/sp*100:0,markup=cost?profit/cost*100:0;
  const sw=sw0==null?null:roundUp(sw0);
  const warn=!err&&(sp<cost?"Selling price is below cost.":sw!=null&&sw<cost?"Wholesale price is below cost.":margin<minM?`Margin is below your ${minM}% minimum.`:"");
  const s=(b,l,t="b")=>`<div class="stat ${t}"><small>${l}</small><b>${b}</b></div>`;
  const packRows=p?packsOf(p).map(pk=>{const price=roundUp(sp0*pk.qty),pc=cost*pk.qty;
    return {name:pk.name,qty:pk.qty,pc,price,wprice:sw0==null?null:roundUp(sw0*pk.qty),pr:price-pc}}):[];
  $("prOut").innerHTML=err?`<p class="err">${esc(err)}</p>`:`${note?`<p class="hint">${esc(note)}</p>`:""}<div class="stats">${s(naira(sp)+cpy(sp),`Retail price per ${esc(p?.unit||"unit")}`,"p")}${sw!=null?s(naira(sw)+cpy(sw),`Wholesale price per ${esc(p?.unit||"unit")}`,"p"):""}${s(naira(profit),"Retail profit per unit")}${sw!=null?s(naira(sw-cost),"Wholesale profit per unit"):""}
  ${s(margin.toFixed(1)+"%","Gross margin (profit ÷ price)","p")}${s(markup.toFixed(1)+"%","Markup (profit ÷ cost)")}
  ${p?s(naira(profit*p.stock),`Profit at current stock (${p.stock} ${esc(p.unit)})`):""}</div>
  ${packRows.length>1?`<div class="tbl"><table><tr><th>Pack</th><th>Contains</th><th>Cost</th><th>Retail price</th>${sw!=null?"<th>Wholesale price</th>":""}<th>Retail profit</th></tr>${packRows.map(r=>`<tr><td>${esc(r.name)}</td><td>${r.qty} ${esc(p.unit)}</td><td>${naira(r.pc)}</td><td><b>${naira(r.price)}</b>${cpy(r.price)}</td>${sw!=null?`<td><b>${naira(r.wprice)}</b>${cpy(r.wprice)}</td>`:""}<td>${naira(r.pr)}</td></tr>`).join("")}</table></div>`:""}
  ${warn?`<p class="err">${esc(warn)}</p>`:""}${p&&canFeature("pricing")?`<button class="btn" id="apply" type="button">Apply prices to ${esc(p.name)}</button>`:""}`;
  $("apply")?.addEventListener("click",ev=>guard(ev.target,async()=>{
    if(sp<=0)throw new Error("Selling price must be greater than zero.");
    if(warn&&!confirm(warn+" Apply anyway?"))return;
    const packs=packRows.slice(1).map(r=>({name:r.name,qty:r.qty,price:r.price,...(r.wprice!=null?{wholesale:r.wprice}:{})}));
    await runTx(async t=>{t.update(doc(db,"products",p.id),{price:sp,...(sw!=null?{wholesalePrice:sw}:{}),packs,updatedAt:serverTimestamp()});
      t.set(doc(collection(db,"priceChanges")),{productId:p.id,oldPrice:p.price,newPrice:sp,...(sw!=null?{oldWholesale:p.wholesalePrice??null,newWholesale:sw}:{}),by:user.email,at:nowTs()})});
    await load();calc();toast("Selling prices updated")}));
}
$("prForm").addEventListener("input",calc);

// ---- settings: categories, markup rules, expiry reminders (admins only)
const OPS=["<","<=",">",">=","=","<>"];
function ruleRow(r={op:"<",value:"",markup:"",wholesale:""}){const d=document.createElement("div");d.className="rulerow";
  d.innerHTML=`<span>If cost</span><select class="r_op">${OPS.map(o=>`<option value="${esc(o)}"${o===r.op?" selected":""}>${esc(o)}</option>`).join("")}</select><input class="r_v" type="number" min="0" step="0.01" placeholder="Cost (₦)" value="${esc(r.value)}"><span>retail</span><input class="r_m" type="number" min="0" step="0.01" placeholder="Retail %" value="${esc(r.markup)}"><span>% wholesale</span><input class="r_w" type="number" min="0" step="0.01" placeholder="Wholesale %" value="${esc(r.wholesale??"")}"><span>%</span><button type="button" class="btn ghost sm r_x">Remove</button>`;
  $("csRules").append(d)}
$("addRule").onclick=()=>ruleRow();
$("csRules").addEventListener("click",e=>{if(e.target.closest(".r_x"))e.target.closest(".rulerow").remove()});
const ruleText=c=>{const e=v=>v===""||v==null;
  return [...(c.rules||[]).map(r=>`cost ${r.op} ${Number(r.value).toLocaleString("en-NG")} → retail ${r.markup}%${e(r.wholesale)?"":`, wholesale ${r.wholesale}%`}`),
  e(c.defaultMarkup)&&e(c.defaultWholesale)?"":`otherwise retail ${e(c.defaultMarkup)?"none":c.defaultMarkup+"%"}, wholesale ${e(c.defaultWholesale)?"none":c.defaultWholesale+"%"}`].filter(Boolean).join("; ")||"No rules"};
function settingsView(){
  shopsView();rcFill(RC);supermarketsView();settingsTabsView();
  $("csList").innerHTML=C.length?"<table><tr><th>Category</th><th>Branches</th><th>Markup rules</th><th>Discount</th><th>Minimum stock</th><th>Expiry reminder</th><th>Products</th><th></th></tr>"+C.map(c=>`<tr><td>${esc(c.name)}</td><td style="white-space:normal">${esc(shopIdsOf(c).map(id=>SH.find(s=>s.id===id)?.name).filter(Boolean).join(", ")||"Unassigned")}</td><td style="white-space:normal">${esc(ruleText(c))}</td><td>${c.discountType==="percent"?`${c.discountValue}% off`:c.discountType==="fixed"?`${naira(c.discountValue)} off per sold unit`:"—"}</td><td>${c.minStock===""||c.minStock==null?"Not set":c.minStock}</td><td>${c.expiryMonths} mo before</td><td>${PA.filter(p=>p.category===c.name).length}</td>
    <td><button class="btn sm ghost" data-ce="${c.id}">Edit</button> <button class="btn sm ghost" data-cd="${c.id}">Delete</button></td></tr>`).join("")+"</table>":'<p class="empty">No categories yet. Add your first one above.</p>';
  $("csList").querySelectorAll("[data-ce]").forEach(b=>b.onclick=()=>{const c=C.find(x=>x.id===b.dataset.ce);
    $("csForm").reset();$("csRules").innerHTML="";$("cs_id").value=c.id;$("cs_name").value=c.name;$("cs_def").value=c.defaultMarkup??"";$("cs_dw").value=c.defaultWholesale??"";$("cs_discountType").value=c.discountType||"";$("cs_discountValue").value=c.discountValue??"";$("cs_exp").value=c.expiryMonths??1;$("cs_min").value=c.minStock??"";csShopsDraw(shopIdsOf(c));
    (c.rules||[]).forEach(r=>ruleRow(r));scrollTo(0,0)});
  $("csList").querySelectorAll("[data-cd]").forEach(b=>b.onclick=()=>guard(b,async()=>{
    const c=C.find(x=>x.id===b.dataset.cd);
    if(PA.some(p=>p.category===c.name))throw new Error("Products still use this category. Move them first.");
    if(!confirm(`Delete category "${c.name}"?`))return;
    await runTx(async t=>t.delete(doc(db,"categories",c.id)));
    await load();settingsView();toast("Category deleted")}));
}
function settingsTabsView(){
  const panels=[...document.querySelectorAll("[data-settings-panel]")];
  const tabs=[...document.querySelectorAll("[data-settings-tab]")];
  const available=panels.filter(p=>p.id!=="supermarketSettings"||isSuper());
  tabs.forEach(b=>{b.hidden=!available.some(p=>p.id===b.dataset.settingsTab)});
  if(!available.some(p=>p.id===settingsTab))settingsTab=available[0]?.id||"";
  panels.forEach(p=>{p.hidden=p.id!==settingsTab||p.id==="supermarketSettings"&&!isSuper()});
  tabs.forEach(b=>{
    const active=b.dataset.settingsTab===settingsTab;
    b.classList.toggle("on",active);b.setAttribute("aria-current",active?"page":"false")
  })
}
document.querySelector(".settings-tabs").addEventListener("click",e=>{
  const button=e.target.closest("[data-settings-tab]");
  if(!button||button.hidden)return;
  settingsTab=button.dataset.settingsTab;settingsTabsView()
});
function supermarketsView(){
  const box=$("supermarketSettings");
  box.hidden=!isSuper();
  if(!isSuper())return;
  $("supermarketList").innerHTML=SM.length?`<table><tr><th>Supermarket</th><th>Status</th><th></th></tr>${SM.map(s=>{
    const legacy=isDefaultSupermarket(s);
    return`<tr><td>${esc(supermarketName(s))}${legacy?' <span class="tag t-ok">Original · legacy data</span>':""}</td><td>${s.id===supermarketId?"Active":"Available"}</td>
      <td>${legacy?"Protected":`<button type="button" class="btn sm ghost" data-sm-delete="${s.id}">Delete</button>`}</td></tr>`
  }).join("")}</table>`:'<p class="empty">No supermarkets yet.</p>'
}
async function deleteSupermarketData(id){
  const branches=await getDocs(firestoreQuery(collection(db,"shops"),where("supermarketId","==",id)));
  const branchIds=new Set(branches.docs.map(d=>d.id));
  for(const name of TENANT_COLLECTIONS){
    while(true){
      const snapshot=await getDocs(firestoreQuery(collection(db,name),where("supermarketId","==",id),limit(450)));
      if(snapshot.empty)break;
      const batch=writeBatch(db);
      snapshot.docs.forEach(d=>batch.delete(d.ref));
      await batch.commit()
    }
  }
  const users=await getDocs(collection(db,"users"));
  for(let i=0;i<users.docs.length;i+=450){
    const batch=writeBatch(db),updates=users.docs.slice(i,i+450).filter(d=>{
      const data=d.data();
      return(Array.isArray(data.supermarkets)&&data.supermarkets.includes(id))
        ||(Array.isArray(data.shops)&&data.shops.some(shopId=>branchIds.has(shopId)))
    });
    updates.forEach(d=>{
      const data=d.data(),update={};
      if(Array.isArray(data.supermarkets)&&data.supermarkets.includes(id))
        update.supermarkets=data.supermarkets.filter(supermarketId=>supermarketId!==id);
      if(Array.isArray(data.shops)&&data.shops.some(shopId=>branchIds.has(shopId)))
        update.shops=data.shops.filter(shopId=>!branchIds.has(shopId));
      batch.update(d.ref,update)
    });
    if(updates.length)await batch.commit()
  }
  await runTx(t=>t.delete(doc(db,"supermarkets",id)))
}
async function deleteSupermarket(id){
  if(!isSuper())throw new Error("Only the account owner can delete a supermarket.");
  const target=SM.find(s=>s.id===id);
  if(!target)throw new Error("Supermarket not found.");
  if(id==="default"||target.isDefault===true)throw new Error("The original supermarket contains the legacy data and cannot be deleted.");
  const remaining=SM.filter(s=>s.id!==id);
  if(!remaining.length)throw new Error("At least one supermarket must remain.");
  if(!confirm(`Permanently delete "${target.name}" and all its branches, products, stock, sales, and history? This cannot be undone.`))return;
  if(supermarketId===id){
    const next=remaining.find(s=>s.id==="default"||s.isDefault===true)||remaining[0];
    $("supermarketSel").value=next.id;
    await $("supermarketSel").onchange();
    if(supermarketId!==next.id)throw new Error("Switch to another supermarket before deleting this one.");
  }
  await deleteSupermarketData(id);
  SM=SM.filter(s=>s.id!==id);
  localStorage.removeItem(`dr_branch_${id}`);
  supermarketUi();supermarketsView();
  toast("Supermarket and its data deleted")
}
$("supermarketList").addEventListener("click",e=>{
  const button=e.target.closest("[data-sm-delete]");
  if(button)guard(button,()=>deleteSupermarket(button.dataset.smDelete))
});
$("supermarketForm").onsubmit=e=>{e.preventDefault();guard($("supermarketSave"),async()=>{
  if(!isSuper())throw new Error("Only the account owner can add a supermarket.");
  const name=$("supermarketName").value.trim();
  if(!name)throw new Error("Enter a supermarket name.");
  if(SM.some(s=>s.name.toLowerCase()===name.toLowerCase()))throw new Error("A supermarket with that name already exists.");
  const ref=doc(collection(db,"supermarkets"));
  await runTx(t=>t.set(ref,{name,isDefault:false,migrationComplete:true,createdAt:serverTimestamp()}));
  SM.push({id:ref.id,name,isDefault:false,migrationComplete:true});
  $("supermarketName").value="";supermarketUi();supermarketsView();toast("Supermarket added");
  $("supermarketSel").value=ref.id;await $("supermarketSel").onchange()
})};
$("csReset").onclick=()=>{$("csForm").reset();$("csRules").innerHTML="";$("cs_id").value="";csShopsDraw([])};
$("csForm").onsubmit=e=>{e.preventDefault();guard($("csSave"),async()=>{
  const id=$("cs_id").value,name=$("cs_name").value.trim();
  if(!name)throw new Error("Enter a category name.");
  const shopIds=csSel();if(!shopIds.length)throw new Error("Tick at least one branch that sells this category.");
  if(C.some(c=>c.name.toLowerCase()===name.toLowerCase()&&c.id!==id))throw new Error("That category already exists.");
  const rules=[...document.querySelectorAll("#csRules .rulerow")].map(r=>{
    const op=r.querySelector(".r_op").value,v=r.querySelector(".r_v").value,mk=r.querySelector(".r_m").value,wh=r.querySelector(".r_w").value;
    if(v===""||mk==="")throw new Error("Fill in the cost and retail markup for every rule, or remove the empty rule.");
    return{op,value:parseFloat(v),markup:parseFloat(mk),wholesale:wh===""?"":parseFloat(wh)}});
  const defRaw=$("cs_def").value,dwRaw=$("cs_dw").value,expiryMonths=parseFloat($("cs_exp").value);
  const discount=readDiscount("cs_discountType","cs_discountValue","category");
  if(!(expiryMonths>0))throw new Error("Expiry reminder must be above zero months.");
  const minRaw=$("cs_min").value;if(minRaw!==""&&!(parseFloat(minRaw)>=0))throw new Error("Minimum stock cannot be negative.");
  const data={name,shopIds,minStock:minRaw===""?"":parseFloat(minRaw),rules,defaultMarkup:defRaw===""?"":parseFloat(defRaw),defaultWholesale:dwRaw===""?"":parseFloat(dwRaw),...discount,expiryMonths,updatedAt:serverTimestamp()};
  const old=id?C.find(c=>c.id===id):null,renamed=old&&old.name!==name?PA.filter(p=>p.category===old.name):[];
  await runTx(async t=>{
    t.set(id?doc(db,"categories",id):doc(collection(db,"categories")),data);
    renamed.forEach(p=>t.update(doc(db,"products",p.id),{category:name,updatedAt:serverTimestamp()}))});
  $("csReset").click();await load();settingsView();toast("Category saved")})};

// ---- transactions (superadmin only): look up any day, week or month, then export CSV
const pad2=n=>String(n).padStart(2,"0");
const ymd=d=>`${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;
const fromYmd=s=>{const [y,m,d]=s.split("-").map(Number);return new Date(y,m-1,d)};
const TX_TYPES=["Stock in","Sale","Return","Damaged","Expired","Missing","Theft or loss","Internal consumption","Supplier return","Stock transfer","Authorized correction"];
$("tx_r").innerHTML+=TX_TYPES.map(t=>`<option>${esc(t)}</option>`).join("");
let TX=[],txReq=0,txSpan=null;
function txRange(){
  const p=$("tx_p").value;let a,b;
  if(p==="range"){if(!$("tx_f").value||!$("tx_t").value)return null;
    a=fromYmd($("tx_f").value);b=fromYmd($("tx_t").value);if(b<a)[a,b]=[b,a];
    b=new Date(b.getFullYear(),b.getMonth(),b.getDate()+1)}
  else{if(!$("tx_d").value)return null;const d=fromYmd($("tx_d").value);
    if(p==="day"){a=d;b=new Date(d.getFullYear(),d.getMonth(),d.getDate()+1)}
    else if(p==="week"){a=new Date(d.getFullYear(),d.getMonth(),d.getDate()-((d.getDay()+6)%7));b=new Date(a.getFullYear(),a.getMonth(),a.getDate()+7)}
    else{a=new Date(d.getFullYear(),d.getMonth(),1);b=new Date(d.getFullYear(),d.getMonth()+1,1)}}
  return[a,b]}
function txToggle(){const p=$("tx_p").value;$("tx_dl").hidden=p==="range";$("tx_fl").hidden=$("tx_tl").hidden=p!=="range";
  if(p==="range"&&!$("tx_f").value){$("tx_f").value=$("tx_t").value=$("tx_d").value||ymd(new Date())}}
function txView(){if(!$("tx_d").value)$("tx_d").value=ymd(new Date());txToggle();txLoad()}
async function txLoad(){
  const r=txRange(),my=++txReq;txSpan=r;
  if(!r){TX=[];$("txRange").textContent="";$("txSum").innerHTML="";$("txTable").innerHTML='<p class="empty">Pick a date to see transactions.</p>';return}
  $("txRange").textContent=`Showing ${r[0].toLocaleDateString("en-NG")} to ${new Date(r[1]-1).toLocaleDateString("en-NG")}`;
  $("txTable").innerHTML='<p class="empty">Loading…</p>';
  try{const s=await getDocs(query(collection(db,"movements"),where("at",">=",Timestamp.fromDate(r[0])),where("at","<",Timestamp.fromDate(r[1])),orderBy("at","desc")));
    if(my!==txReq)return;
    TX=s.docs.map(d=>({id:d.id,...d.data()}));txDraw()}
  catch(e){console.error(e);if(my===txReq)$("txTable").innerHTML='<p class="empty">Could not load transactions.</p>'}}
function txRows(){
  const t=$("tx_r").value,q=$("tx_q").value.trim().toLowerCase();
  return TX.filter(x=>!shop||prodOf(x.productId)).map(x=>{const p=prodOf(x.productId),b=B.find(y=>y.id===x.batchId);
    return{when:x.at?.toDate()||null,product:p?.name||"Archived product",sku:p?.sku||"",category:p?.category||"",unit:p?.unit||"",qty:x.qty,reason:x.reason||"",batch:b?.batchNo||"",ref:x.ref||b?.ref||"",note:x.note||"",by:x.by||""}})
    .filter(r=>(!t||r.reason===t)&&(!q||[r.product,r.sku,r.reason,r.batch,r.ref,r.note,r.by].join(" ").toLowerCase().includes(q)))}
function txDraw(){
  const rows=txRows(),inn=rows.filter(r=>r.qty>0).reduce((s,r)=>s+r.qty,0),out=rows.filter(r=>r.qty<0).reduce((s,r)=>s-r.qty,0);
  const st=(l,v,t="b")=>`<div class="stat ${t}"><small>${l}</small><b>${v}</b><em>&nbsp;</em></div>`;
  $("txSum").innerHTML=st("Transactions",rows.length,"p")+st("Units received",r6(inn).toLocaleString("en-NG"))+st("Units removed",r6(out).toLocaleString("en-NG"))+st("Net change",(inn>=out?"+":"")+r6(inn-out).toLocaleString("en-NG"),"p");
  const MAX=1000;
  $("txTable").innerHTML=rows.length?`<table><tr><th>When</th><th>Product</th><th>SKU</th><th>Qty</th><th>Type</th><th>Batch</th><th>Reference</th><th>Note</th><th>By</th></tr>`+
    rows.slice(0,MAX).map(r=>`<tr><td>${r.when?r.when.toLocaleString("en-NG"):""}</td><td>${esc(r.product)}</td><td>${esc(r.sku)}</td><td class="${r.qty>0?"pos":"neg"}">${r.qty>0?"+":""}${r.qty} ${esc(r.unit)}</td><td>${esc(r.reason)}</td><td>${esc(r.batch||"—")}</td><td>${esc(r.ref||"—")}</td><td>${esc(r.note)}</td><td>${esc(r.by)}</td></tr>`).join("")+"</table>"+(rows.length>MAX?`<p class="empty">Showing the first ${MAX} of ${rows.length}. Export the CSV to get all of them.</p>`:""):'<p class="empty">No transactions in this period.</p>'}
const csvCell=v=>{let s=String(v??"");if(typeof v==="string"&&/^[=+\-@\t\r]/.test(s))s="'"+s;return/[",\n\r]/.test(s)?`"${s.replace(/"/g,'""')}"`:s};
function txExport(){
  if(!canFeature("transactions"))return;const rows=txRows();
  if(!rows.length){toast("Nothing to export for this period.",true);return}
  const head=["Date","Time","Product","SKU","Category","Type","Quantity (base units)","Unit","Batch","Reference","Note","By"];
  const lines=[head,...rows.map(r=>[r.when?ymd(r.when):"",r.when?`${pad2(r.when.getHours())}:${pad2(r.when.getMinutes())}:${pad2(r.when.getSeconds())}`:"",r.product,r.sku,r.category,r.reason,r.qty,r.unit,r.batch,r.ref,r.note,r.by])].map(l=>l.map(csvCell).join(","));
  const blob=new Blob(["\ufeff"+lines.join("\r\n")],{type:"text/csv;charset=utf-8"}),a=document.createElement("a");
  a.href=URL.createObjectURL(blob);a.download=`transactions_${ymd(txSpan[0])}_to_${ymd(new Date(txSpan[1]-1))}.csv`;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  toast(`Exported ${rows.length} transactions`)}
$("tx_p").onchange=()=>{txToggle();txLoad()};
["tx_d","tx_f","tx_t"].forEach(id=>$(id).onchange=txLoad);
$("tx_r").onchange=txDraw;$("tx_q").oninput=txDraw;$("tx_csv").onclick=txExport;
// ---- sales: cart, manual price, discount, atomic stock deduction, receipts
let CART=[],saving=false;
let heldSalesOpen=false;
function renderHeldSales(){
  const box=$("slHeld"),toggle=$("slHeldToggle"),count=$("slHeldCount");if(!box||!toggle||!count)return;
  toggle.hidden=!user;count.textContent=String(heldSales.length);
  toggle.setAttribute("aria-expanded",String(!!user&&heldSalesOpen));
  box.hidden=!user||!heldSalesOpen;
  if(!user){box.innerHTML="";return}
  if(!heldSalesOpen)return;
  if(heldSalesError){box.innerHTML=`<h4>HELD SALES — THIS ACCOUNT</h4><p class="err">${esc(heldSalesError)}</p>`;return}
  if(heldSalesLoading){box.innerHTML='<h4>HELD SALES — THIS ACCOUNT</h4><p class="hint">Syncing held sales for this account…</p>';return}
  if(!heldSales.length){box.innerHTML='<h4>HELD SALES — THIS ACCOUNT</h4><p class="empty">No held sales yet.</p>';return}
  box.innerHTML=`<h4>HELD SALES — THIS ACCOUNT</h4><div class="held">${heldSales.map(h=>{
    const itemCount=(h.items||[]).reduce((sum,item)=>sum+(Number(item.q)||0),0),date=h.createdAt?.toDate?.()||new Date(h.createdMs||Date.now());
    return`<div class="hld"><span><b>${esc(h.customer||"Sale in progress")}</b><small>${itemCount} item${itemCount===1?"":"s"} · ${naira(h.total||0)} · ${esc(h.shopName||"No shop")} · ${esc(date.toLocaleString())}</small></span><span class="row"><button type="button" class="btn sm" data-held-resume="${esc(h.id)}">Resume</button><button type="button" class="btn ghost sm" data-held-delete="${esc(h.id)}" aria-label="Delete held sale">×</button></span></div>`
  }).join("")}</div>`
}
 $("slHeldToggle").onclick=()=>{heldSalesOpen=!heldSalesOpen;renderHeldSales()};
function startHeldSalesSync(uid){
  heldSalesUnsub?.();heldSales=[];heldSalesLoading=true;heldSalesError="";renderHeldSales();
  heldSalesUnsub=onSnapshot(query(collection(db,"heldSales"),where("ownerUid","==",uid)),snapshot=>{
    heldSales=snapshot.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.toMillis?.()??b.createdMs??0)-(a.createdAt?.toMillis?.()??a.createdMs??0));
    heldSalesLoading=false;heldSalesError="";renderHeldSales()
  },error=>{
    console.error(error);heldSalesLoading=false;heldSalesError="Could not sync held sales. Check the Firestore rules for the heldSales collection.";renderHeldSales()
  })
}
const byExp=(a,b)=>(a.expiry?.seconds??9e12)-(b.expiry?.seconds??9e12);
const money=n=>Math.round(n*100)/100;
// default price for the chosen unit; pack prices fall back to base price x pack size
const slBasePrice=(p,idx,type)=>{const pk=packsOf(p)[idx];if(!pk)return 0;const w=type==="wholesale";
  const base=(w?p.wholesalePrice:p.price)||0;
  if(idx===0)return base;
  const own=w?pk.wholesale:pk.price;return own!=null?own:money(base*pk.qty)};
function slPriceInfo(p,idx,type){
  const original=slBasePrice(p,idx,type);
  let price=original;
  const discounts=[[catOf(p),"category"],[p,"product"]],applied=[];
  discounts.forEach(([source,label])=>{
    const discountType=source?.discountType,value=Number(source?.discountValue);
    if(!["percent","fixed"].includes(discountType)||!Number.isFinite(value)||value<=0)return;
    const amount=Math.min(price,discountType==="percent"?price*value/100:value);
    price=money(Math.max(0,price-amount));
    applied.push(discountType==="percent"?`${label} ${value}%`:`${label} ${naira(value)}`);
  });
  return{original,price,applied}
}
const slPrice=(p,idx,type)=>slPriceInfo(p,idx,type).price;
function slHint(){
  const p=prodOf($("sl_p").value);if(!p)return;
  const idx=+$("sl_u").value,pk=packsOf(p)[idx],n=pk?r6(num("sl_q")*pk.qty):0;
  const used=r6(CART.filter(l=>l.pid===p.id).reduce((s,l)=>s+l.q*l.mult,0)),left=r6(p.stock-used);
  const priceInfo=slPriceInfo(p,idx,$("sl_t").value);
  $("sl_i").textContent=`In stock: ${p.stock} ${p.unit}`+(used?`, ${left} left after cart`:"")+(n>left?". That is more than you have.":"")+(priceInfo.applied.length?`. Discounted from ${naira(priceInfo.original)} (${priceInfo.applied.join(" + ")})`:"")+(priceInfo.price?"":`. No ${$("sl_t").value} price set, enter one.`)}
function slFill(){
  const p=prodOf($("sl_p").value);if(!p){$("sl_pr").value="";return}
  const v=slPrice(p,+$("sl_u").value,$("sl_t").value);$("sl_pr").value=v||"";slHint()}
packSel("sl_u",null);
const SL_EMPTY='<p class="empty">Select an item to be purchased from the list on your left side</p>';
function slListDraw(){const q=$("sl_s").value.trim().toLowerCase(),sel=$("sl_p").value;
  const m=P.filter(p=>!q||[p.name,p.sku,p.barcode,productCategory(p)].join(" ").toLowerCase().includes(q)).sort((a,b)=>String(a.name).localeCompare(String(b.name))).slice(0,200);
  $("sl_list").innerHTML=m.length?m.map(p=>`<button type="button" data-id="${p.id}" class="${p.id===sel?"on":""}${isOut(p)?" out":""}">${esc(p.name)}<small>${p.stock} ${esc(p.unit)}${p.price>0?" · "+naira(p.price):""}</small></button>`).join(""):'<p class="empty">No matching product.</p>'}
function slPick(p){if(!p)return;$("sl_p").value=p.id;packSel("sl_u",p);
  $("sl_card").innerHTML=`<b>${esc(p.name)}</b><small>${esc(p.sku)} · ${esc(productCategory(p))} · ${p.stock} ${esc(p.unit)} in stock</small>`;
  slFill();slListDraw();$("sl_q").focus();$("sl_q").select()}
function slReset(){$("sl_p").value="";$("sl_s").value="";packSel("sl_u",null);$("sl_pr").value="";$("sl_q").value=1;$("sl_i").textContent="";$("sl_card").innerHTML=SL_EMPTY;slListDraw();$("sl_s").focus()}
$("sl_s").oninput=slListDraw;
$("sl_s").onkeydown=e=>{if(e.key!=="Enter")return;e.preventDefault();const q=$("sl_s").value.trim().toLowerCase();if(!q)return;
  const ex=P.find(p=>[p.sku,p.barcode].some(v=>v&&String(v).toLowerCase()===q)),m=P.filter(p=>[p.name,p.sku,p.barcode,productCategory(p)].join(" ").toLowerCase().includes(q));
  slPick(ex||(m.length===1?m[0]:null))};
$("sl_list").onclick=e=>{const b=e.target.closest("button");if(b)slPick(prodOf(b.dataset.id))};
$("sl_u").addEventListener("change",slFill);$("sl_t").addEventListener("change",slFill);$("sl_q").addEventListener("input",slHint);

$("slForm").onsubmit=e=>{e.preventDefault();
  if(SH.length&&!shop){toast("Choose a branch in the left menu first. Sales are recorded per branch.",true);return}
  const p=prodOf($("sl_p").value);if(!p){toast("Choose a product.",true);return}
  const idx=+$("sl_u").value,pk=packsOf(p)[idx],q=num("sl_q"),price=num("sl_pr");
  if(!pk){toast("Choose the unit to sell.",true);return}
  if(!(q>0)){toast("Quantity must be greater than zero.",true);return}
  if(!(price>0)){toast("Enter a price above zero.",true);return}
  const used=CART.filter(l=>l.pid===p.id).reduce((s,l)=>s+l.q*l.mult,0);
  if(r6(used+q*pk.qty)>p.stock){toast(`Only ${p.stock} ${p.unit} of ${p.name} in stock.`,true);return}
  const ex=CART.find(l=>l.pid===p.id&&l.idx===idx&&l.price===price);
  if(ex)ex.q=r6(ex.q+q);else CART.push({pid:p.id,name:p.name,sku:p.sku,unit:p.unit,pname:pk.name,idx,mult:pk.qty,q,price});
  slReset();slCartDraw()};

const slLine=l=>money(l.q*l.price);
function slTot(){
  const sub=money(CART.reduce((s,l)=>s+slLine(l),0)),dv=Math.max(num("sl_dv"),0),pct=$("sl_dt").value==="pct";
  const disc=money(Math.min(pct?sub*Math.min(dv,100)/100:dv,sub));
  return{sub,disc,total:money(sub-disc)}}
function slSum(){const T=slTot(),ps=readPays(T.total),paid=money(ps.reduce((s,p)=>s+p.amount,0)),show=ps.length>1||(ps[0]&&ps[0].raw!=="");
  $("slTot").innerHTML=`<div><span>Subtotal</span><b>${naira(T.sub)}</b></div><div><span>Discount</span><b>${T.disc?"− "+naira(T.disc):naira(0)}</b></div><div class="gt"><span>Total</span><span>${naira(T.total)}</span></div>${show?`<div><span>Paid</span><b>${naira(paid)}</b></div><div><span>${paid>=T.total?"Change":"Remaining"}</span><b>${naira(money(Math.abs(paid-T.total)))}</b></div>`:""}`;
  $("slDone").disabled=!CART.length||saving;$("slHold").disabled=!CART.length||saving}
function slCartDraw(){
  $("slCart").innerHTML=(CART.length?`<table><tr><th>Item</th><th>Qty</th><th>Price (₦)</th><th>Total</th><th></th></tr>${CART.map((l,i)=>`<tr data-i="${i}"><td>${esc(l.name)}<small class="hint" style="display:block">${esc(l.pname)}${l.mult>1?` (${l.mult} ${esc(l.unit)})`:""}</small></td><td><input class="c_q" type="number" min="0" step="any" value="${l.q}"></td><td><input class="c_p" type="number" min="0" step="0.01" value="${l.price}"></td><td class="c_t">${naira(slLine(l))}</td><td><button type="button" class="btn sm ghost c_x" aria-label="Remove">×</button></td></tr>`).join("")}</table>`:'<p class="empty">The cart is empty. Search a product above and add it.</p>');
  slSum()}
$("slCart").addEventListener("input",e=>{const tr=e.target.closest("tr[data-i]");if(!tr)return;const l=CART[+tr.dataset.i];if(!l)return;
  l.q=parseFloat(tr.querySelector(".c_q").value)||0;l.price=parseFloat(tr.querySelector(".c_p").value)||0;
  tr.querySelector(".c_t").textContent=naira(slLine(l));slSum()});
$("slCart").addEventListener("click",e=>{const b=e.target.closest(".c_x");if(!b)return;CART.splice(+b.closest("tr").dataset.i,1);slCartDraw()});
$("slCheck").addEventListener("input",slSum);
$("slClear").onclick=()=>{if(CART.length&&!confirm("Clear the whole cart?"))return;CART=[];$("slCheck").reset();payReset();slCartDraw()};
$("slHold").onclick=()=>guard($("slHold"),async()=>{
  if(!CART.length)throw new Error("Add at least one product before keeping a sale.");
  if(!user?.uid)throw new Error("Sign in again before keeping this sale.");
  if(SH.length&&!shop)throw new Error("Choose a branch before keeping this sale.");
  const totals=slTot(),payments=readPays(totals.total).map(p=>({method:p.method,amount:p.raw}));
  const ref=doc(collection(db,"heldSales")),createdMs=Date.now();
  await runTx(async t=>t.set(ref,{ownerUid:user.uid,shopId:shop||"",
    shopName:SH.find(s=>s.id===shop)?.name||"",items:CART.map(item=>({...item,sku:item.sku||"",unit:item.unit||""})),
    customer:$("sl_cu").value.trim(),note:$("sl_n").value.trim(),discountType:$("sl_dt").value,
    discountValue:$("sl_dv").value,subtotal:totals.sub,discount:totals.disc,total:totals.total,
    payments,createdMs,createdAt:serverTimestamp(),updatedAt:serverTimestamp()}));
  CART=[];$("slCheck").reset();payReset();slReset();slCartDraw();
  toast("Sale kept. It will appear on other devices when synced.")
}).finally(slSum);
async function resumeHeldSale(id){
  const held=heldSales.find(item=>item.id===id);
  if(!held||held.ownerUid!==user?.uid)throw new Error("This held sale is no longer available to your account.");
  if(CART.length&&!confirm("Replace the current sale with this held sale?"))return;
  if(held.shopId&&held.shopId!==shop){
    if(!allowedShops().some(s=>s.id===held.shopId))throw new Error("You do not have access to the shop for this held sale.");
    shop=held.shopId;localStorage.setItem(branchStorageKey(),shop);$("shopSel").value=shop;await load()
  }
  const items=(held.items||[]).map(line=>{
    const p=P.find(product=>product.id===line.pid);
    if(!p)throw new Error(`${line.name||"An item"} is no longer available in this shop.`);
    let idx=Number(line.idx),pk=packsOf(p)[idx];
    if(!pk||pk.qty!==Number(line.mult)){
      idx=packsOf(p).findIndex(pack=>pack.name===line.pname&&pack.qty===Number(line.mult));
      pk=packsOf(p)[idx]
    }
    if(!pk)throw new Error(`The saved unit for ${line.name} is no longer available.`);
    const q=Number(line.q),price=Number(line.price);
    if(!Number.isFinite(q)||q<=0||!Number.isFinite(price)||price<0)throw new Error(`The saved quantity or price for ${line.name} is invalid.`);
    return{pid:p.id,name:p.name,sku:p.sku||"",unit:p.unit||"",pname:pk.name,idx,mult:pk.qty,q,price}
  });
  if(!items.length)throw new Error("This held sale contains no items.");
  await runTx(async t=>t.delete(doc(db,"heldSales",id)));
  CART=items;$("sl_cu").value=held.customer||"";$("sl_n").value=held.note||"";
  $("sl_dt").value=held.discountType==="pct"?"pct":"amt";$("sl_dv").value=held.discountValue??0;
  $("sl_p").value="";$("sl_s").value="";packSel("sl_u",null);$("sl_pr").value="";$("sl_i").textContent="";$("sl_card").innerHTML=SL_EMPTY;
  $("slPays").innerHTML="";
  const payments=Array.isArray(held.payments)?held.payments:[];
  if(payments.length)payments.forEach(p=>payRow(PAYM.includes(p.method)?p.method:"Cash",p.amount??""));else payRow();
  slCartDraw();slListDraw();toast("Held sale restored")
}
$("slHeld").addEventListener("click",e=>{
  const resume=e.target.closest("[data-held-resume]");
  if(resume){guard(resume,()=>resumeHeldSale(resume.dataset.heldResume));return}
  const remove=e.target.closest("[data-held-delete]");
  if(remove)guard(remove,async()=>{
    const held=heldSales.find(item=>item.id===remove.dataset.heldDelete);
    if(!held||held.ownerUid!==user?.uid)throw new Error("This held sale is no longer available to your account.");
    if(!confirm("Delete this held sale from all devices?"))return;
    await runTx(async t=>t.delete(doc(db,"heldSales",held.id)));toast("Held sale deleted")
  })
});

const slNo=()=>{const A="ABCDEFGHJKLMNPQRSTUVWXYZ23456789",d=new Date();
  return`S${d.getFullYear()}${pad2(d.getMonth()+1)}${pad2(d.getDate())}-`+Array.from({length:6},()=>A[Math.floor(Math.random()*A.length)]).join("")};

$("slCheck").onsubmit=e=>{e.preventDefault();if(saving)return;saving=true;guard($("slDone"),async()=>{
  if(!CART.length)throw new Error("Add at least one product to the cart.");
  if(CART.some(l=>!(l.q>0)))throw new Error("Every cart line needs a quantity above zero.");
  if(CART.some(l=>!(l.price>0)))throw new Error("Every cart line needs a price above zero.");
  if(SH.length&&!shop)throw new Error("Choose a branch in the left menu first. Sales are recorded per branch.");
  const pct=$("sl_dt").value==="pct",dv=num("sl_dv");
  if(dv<0)throw new Error("Discount cannot be negative.");
  if(pct&&dv>100)throw new Error("Discount cannot be more than 100%.");
  const T=slTot();
  const below=CART.filter(l=>{const p=prodOf(l.pid);return p&&l.price<p.cost*l.mult}).map(l=>l.name);
  if(below.length&&!confirm("Selling below cost: "+[...new Set(below)].join(", ")+". Continue?"))return;
  const costNow=CART.reduce((s,l)=>{const p=prodOf(l.pid);return s+(p?p.cost*l.mult*l.q:0)},0);
  if(!below.length&&T.total<costNow&&!confirm("After the discount this sale is below cost. Continue?"))return;
  const pays=readPays(T.total).filter(p=>p.amount>0);
  if(!pays.length)throw new Error("Enter a payment amount.");
  const paidSum=money(pays.reduce((s,p)=>s+p.amount,0));
  if(paidSum<T.total-0.005)throw new Error(`Payments are short by ${naira(money(T.total-paidSum))}. Add another payment method, or use Credit (pay later) for the balance.`);
  let change=0;
  if(paidSum>T.total+0.005){const cp=pays.find(p=>p.method==="Cash");
    if(!cp||cp.amount<paidSum-T.total-0.005)throw new Error("Payments are more than the total. Only cash can give change.");
    change=money(paidSum-T.total);cp.amount=money(cp.amount-change)}
  const payment=[...new Set(pays.map(p=>p.method))].join(" + ");
  const receiptNo=slNo(),sref=doc(collection(db,"sales")),customer=$("sl_cu").value.trim(),note=$("sl_n").value.trim();
  let sale;
  await runTx(async t=>{
    const PD={},BT={},batchRows={},pids=[...new Set(CART.map(l=>l.pid))];
    for(const pid of pids){
      const s=await t.get(doc(db,"products",pid));if(!s.exists())throw new Error("A product in the cart no longer exists.");
      PD[pid]={ref:s.ref,d:s.data(),stock:s.data().stock,start:s.data().stock};
      BT[pid]=new Map();batchRows[pid]=B.filter(b=>b.productId===pid&&b.qtyRemaining>0).sort(byExp)}
    const mv=[],items=[];let costTotal=0;
    for(const l of CART){
      const x=PD[l.pid],qty=r6(l.q*l.mult);
      if(qty>x.stock)throw new Error(`Only ${x.stock} ${x.d.unit} of ${x.d.name} in stock.`);
      x.stock=r6(x.stock-qty);
      const nt=`Sale ${receiptNo}`+(customer?` · ${customer}`:"")+(l.mult>1?` · ${l.q} ${l.pname} (${qty} ${x.d.unit})`:"");
      let need=qty;
      for(const candidate of batchRows[l.pid]){
        if(need<=0)break;
        let b=BT[l.pid].get(candidate.id);
        if(!b){
          const bs=await t.get(doc(db,"batches",candidate.id));
          if(!bs.exists()||!(bs.data().qtyRemaining>0))continue;
          b={ref:bs.ref,id:candidate.id,left:bs.data().qtyRemaining,start:bs.data().qtyRemaining};BT[l.pid].set(candidate.id,b)
        }
        const take=Math.min(need,b.left);
        if(take>0){b.left=r6(b.left-take);need=r6(need-take);mv.push({productId:l.pid,batchId:b.id,qty:-take,note:nt})}
      }
      if(need>0)mv.push({productId:l.pid,batchId:null,qty:-need,note:nt});
      costTotal+=(x.d.cost||0)*qty;
      items.push({productId:l.pid,name:x.d.name,sku:x.d.sku||"",unit:x.d.unit,packName:l.pname,packQty:l.mult,qty:l.q,baseQty:qty,unitPrice:l.price,lineTotal:slLine(l)})}
    for(const pid of pids){t.update(PD[pid].ref,{stock:increment(r6(PD[pid].stock-PD[pid].start)),updatedAt:serverTimestamp()});
      BT[pid].forEach(b=>{if(b.left!==b.start)t.update(b.ref,{qtyRemaining:increment(r6(b.left-b.start))})})}
    mv.forEach(m=>t.set(doc(collection(db,"movements")),{...m,reason:"Sale",ref:receiptNo,saleId:sref.id,by:user.email,at:nowTs()}));
    costTotal=money(costTotal);
    sale={receiptNo,shopId:shop,items,subtotal:T.sub,discountType:pct?"percent":"amount",discountValue:dv,discount:T.disc,total:T.total,costTotal,profit:money(T.total-costTotal),payment,payments:pays.map(p=>({method:p.method,amount:p.amount})),change,customer,note,by:user.email};
    t.set(sref,{...sale,at:nowTs()})});
  CART=[];$("slCheck").reset();payReset();slCartDraw();
  try{await load();slListDraw()}catch(err){console.error(err)}
  slToday();
  toast(`Sale ${receiptNo} recorded: ${naira(sale.total)}`);
  try{printReceipt({...sale,at:new Date()})}catch(err){console.error(err)}}).finally(()=>{saving=false;slSum()})};

// ---- receipt template
const RC_DEF={name:"De Rhymes",addr:"",phone:"",head:"",foot:"Thank you for your purchase.",w:"80",s:"13",no:true,date:true,cu:true,pay:true,by:true,note:true};
let RC={...RC_DEF};
const receiptSettingsRef=()=>doc(db,"settings",supermarketId==="default"?"receipt":`receipt_${supermarketId}`);
async function rcLoad(){try{const s=await getDoc(receiptSettingsRef());RC={...RC_DEF,...(s.exists()?s.data():{})}}catch(e){console.error(e)}}
const RC_TXT={name:"rc_name",addr:"rc_addr",phone:"rc_phone",head:"rc_head",foot:"rc_foot",w:"rc_w",s:"rc_s"};
const RC_CHK={no:"rc_no",date:"rc_date",cu:"rc_cu",pay:"rc_pay",by:"rc_by",note:"rc_note"};
function rcFill(c){for(const k in RC_TXT)$(RC_TXT[k]).value=c[k]??"";for(const k in RC_CHK)$(RC_CHK[k]).checked=!!c[k];rcPreview()}
function rcRead(){const c={};for(const k in RC_TXT)c[k]=$(RC_TXT[k]).value.trim();for(const k in RC_CHK)c[k]=$(RC_CHK[k]).checked;return c}
function rcHtml(s,c=RC){
  const d=s.at?.toDate?s.at.toDate():s.at,mw=c.w==="a4"?"190mm":c.w+"mm";
  return `<!doctype html><meta charset="utf-8"><title>${esc(s.receiptNo)}</title><style>body{font:${c.s}px/1.45 ui-monospace,monospace;max-width:${mw};margin:12px auto;color:#000}h2{text-align:center;margin:0 0 2px}p{margin:2px 0;text-align:center}table{width:100%;border-collapse:collapse;margin:10px 0}td{padding:3px 0;vertical-align:top}td:last-child{text-align:right;white-space:nowrap}hr{border:0;border-top:1px dashed #000}.t td{font-weight:700;font-size:1.15em}</style>
  <h2>${esc(c.name)}</h2>${SH.find(x=>x.id===s.shopId)?`<p>${esc(SH.find(x=>x.id===s.shopId).name)}</p>`:""}${c.addr?`<p>${esc(c.addr)}</p>`:""}${c.phone?`<p>${esc(c.phone)}</p>`:""}${c.head?`<p>${esc(c.head)}</p>`:""}
  ${c.no?`<p>${esc(s.receiptNo)}</p>`:""}${c.date&&d?`<p>${d.toLocaleString("en-NG")}</p>`:""}${c.cu&&s.customer?`<p>Customer: ${esc(s.customer)}</p>`:""}<hr>
  <table>${s.items.map(i=>`<tr><td>${esc(i.name)}<br>${i.qty} ${esc(i.packName)} × ${naira(i.unitPrice)}</td><td>${naira(i.lineTotal)}</td></tr>`).join("")}</table><hr>
  <table><tr><td>Subtotal</td><td>${naira(s.subtotal)}</td></tr>${s.discount?`<tr><td>Discount${s.discountType==="percent"?` (${s.discountValue}%)`:""}</td><td>− ${naira(s.discount)}</td></tr>`:""}<tr class="t"><td>Total</td><td>${naira(s.total)}</td></tr>${c.pay?payTxt(s):""}</table>
  <hr>${c.by?`<p>Served by ${esc(s.by)}</p>`:""}${c.note&&s.note?`<p>Note: ${esc(s.note)}</p>`:""}${c.foot?`<p>${esc(c.foot)}</p>`:""}`}
const RC_SAMPLE={receiptNo:"S20260101-ABCD",at:new Date(),customer:"Sample Customer",payment:"Cash",by:"staff",note:"Sample note",subtotal:3500,discount:500,discountType:"amount",discountValue:500,total:3000,
  items:[{name:"Sample product",packName:"Piece",qty:2,unitPrice:1000,lineTotal:2000},{name:"Another item",packName:"Pack",qty:1,unitPrice:1500,lineTotal:1500}]};
function rcPreview(){$("rcPrev").srcdoc=rcHtml(RC_SAMPLE,rcRead())}
$("rcForm").addEventListener("input",rcPreview);
$("rcDef").onclick=()=>rcFill(RC_DEF);
$("rcForm").onsubmit=e=>{e.preventDefault();guard($("rcSave"),async()=>{
  const c=rcRead();if(!c.name)throw new Error("Enter a business name.");
  await runTx(async t=>t.set(receiptSettingsRef(),{...c,updatedAt:serverTimestamp()}));
  RC=c;toast("Receipt template saved")})};

function printReceipt(s){
  const html=rcHtml(s,RC);
  $("rcFrame")?.remove();
  const f=document.createElement("iframe");f.id="rcFrame";
  f.style.cssText="position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.append(f);
  const w=f.contentWindow;w.document.open();w.document.write(html);w.document.close();
  setTimeout(()=>{w.focus();w.print()},300)}

// ---- sales top bar: full screen, receipts, sales report
let slMode="pos";
const slBarBtns=()=>document.querySelectorAll("#slBar .slb[data-t]");
function slFsUi(){const on=document.body.classList.contains("fs");$("slFsT").textContent=on?"Exit full screen":"Full screen";$("slFs").classList.toggle("on",on)}
function slFsOn(){document.body.classList.add("fs");document.querySelector("main").classList.add("full");
  const el=document.documentElement;try{(el.requestFullscreen?.call(el)||Promise.resolve()).catch(()=>{})}catch{}slFsUi()}
function slFsOff(){if(!document.body.classList.contains("fs"))return;
  document.body.classList.remove("fs");document.querySelector("main").classList.remove("full");
  if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});slFsUi()}
$("slFs").onclick=()=>document.body.classList.contains("fs")?slFsOff():slFsOn();
document.addEventListener("fullscreenchange",slFsUi);
document.addEventListener("click",e=>{
  if(!document.body.classList.contains("fs")||document.fullscreenElement||e.target.closest("#slFs"))return;
  try{document.documentElement.requestFullscreen?.().catch(()=>{})}catch{}},true);
slBarBtns().forEach(b=>b.onclick=()=>slTab(b.dataset.t));
function slTab(t){
  const permission={pos:"sales",rv:"sales_report",sr:"sales_report",rf:"refunds"}[t];
  if(permission&&!canFeature(permission)){toast("You do not have access to that Sales section.",true);return}
  slMode=t;
  slBarBtns().forEach(b=>b.classList.toggle("on",b.dataset.t===t));
  $("slPos").hidden=t!=="pos";$("slRv").hidden=t!=="rv";$("slSr").hidden=t!=="sr";$("slRf").hidden=t!=="rf";
  if(t==="rv"||t==="sr"){svBuild(t);svLoad(t)}else if(t==="rf")rfView();else $("sl_s").focus()}
function slToday(){} // today's sales now live in the Sales report panel

const SV_PAYS=["Cash","Transfer","POS","Credit (pay later)"];
const svDraw=k=>k==="rv"?rvDraw():srDraw();
function svBuild(k){const s=SV[k];if(s.built)return;s.built=1;
  $(s.el).innerHTML=`<div class="card grid svf">
    <label>Period<select id="${k}_p"><option value="today">Today</option><option value="yday">Yesterday</option><option value="week">This week</option><option value="month">This month</option><option value="day">Pick a day</option><option value="pweek">Pick a week</option><option value="pmonth">Pick a month</option><option value="range">Custom range</option></select></label>
    <label id="${k}_dl" hidden>Date<input type="date" id="${k}_d"></label>
    <label id="${k}_fl" hidden>From<input type="date" id="${k}_f"></label>
    <label id="${k}_tl" hidden>To<input type="date" id="${k}_t"></label>
    <label>Payment method<select id="${k}_m"><option value="">All methods</option>${SV_PAYS.map(x=>`<option>${esc(x)}</option>`).join("")}</select></label>
    <label>Search<input id="${k}_q" type="search" placeholder="Receipt no, customer, item, staff"></label>
  </div><p class="hint sv" id="${k}_r"></p><div id="${k}_o"></div>`;
  const dsw=()=>{const p=$(k+"_p").value,one=["day","pweek","pmonth"].includes(p);
    $(k+"_dl").hidden=!one;$(k+"_fl").hidden=$(k+"_tl").hidden=p!=="range";
    if(one&&!$(k+"_d").value)$(k+"_d").value=ymd(new Date());
    if(p==="range"&&!$(k+"_f").value)$(k+"_f").value=$(k+"_t").value=ymd(new Date())};
  $(k+"_p").onchange=()=>{dsw();svLoad(k)};
  [k+"_d",k+"_f",k+"_t"].forEach(id=>$(id).onchange=()=>svLoad(k));
  $(k+"_m").onchange=()=>svDraw(k);$(k+"_q").oninput=()=>svDraw(k);
  $(k+"_o").onclick=e=>{const f=e.target.closest("[data-rf]");if(f){slTab("rf");$("rf_q").value=f.dataset.rf;rfFind(f.dataset.rf);return}const b=e.target.closest("[data-rc]");if(b){printReceipt(SV[k].shown[+b.dataset.rc]);return}
    const p=e.target.closest("[data-pay]");if(p){const m=$(k+"_m");m.value=m.value===p.dataset.pay?"":p.dataset.pay;svDraw(k)}}}
function svRange(k){
  const p=$(k+"_p").value,now=new Date(),T=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  const add=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n),wk=d=>add(d,-((d.getDay()+6)%7));
  const mo=d=>[new Date(d.getFullYear(),d.getMonth(),1),new Date(d.getFullYear(),d.getMonth()+1,1)];
  if(p==="today")return[T,add(T,1)];
  if(p==="yday")return[add(T,-1),T];
  if(p==="week"){const a=wk(T);return[a,add(a,7)]}
  if(p==="month")return mo(T);
  if(p==="range"){if(!$(k+"_f").value||!$(k+"_t").value)return null;
    let a=fromYmd($(k+"_f").value),b=fromYmd($(k+"_t").value);if(b<a){const x=a;a=b;b=x}return[a,add(b,1)]}
  if(!$(k+"_d").value)return null;const d=fromYmd($(k+"_d").value);
  if(p==="day")return[d,add(d,1)];if(p==="pweek"){const a=wk(d);return[a,add(a,7)]}return mo(d)}
function svLoad(k){
  const s=SV[k],r=svRange(k),my=++s.req;
  s.unsub?.();s.unsub=null;s.rfUnsub?.();s.rfUnsub=null;s.rf=[];
  if(!r){s.rows=[];$(k+"_r").textContent="";$(k+"_o").innerHTML='<p class="empty">Pick a date to see sales.</p>';return}
  const last=new Date(r[1]-1),f=x=>x.toLocaleDateString("en-NG");
  $(k+"_r").textContent="Showing "+f(r[0])+(r[0].toDateString()===last.toDateString()?"":" to "+f(last));
  $(k+"_o").innerHTML='<p class="empty">Loading…</p>';
  s.unsub=onSnapshot(query(collection(db,"sales"),where("at",">=",Timestamp.fromDate(r[0])),where("at","<",Timestamp.fromDate(r[1])),orderBy("at","desc")),snapshot=>{
    if(my!==s.req)return;
    s.rows=snapshot.docs.map(d=>({id:d.id,...d.data()}));svDraw(k)
  },error=>{
    console.error(error);if(my===s.req)$(k+"_o").innerHTML='<p class="empty">Could not load sales. Check your connection and the Firestore rules for the sales collection.</p>'
  });
  if(k==="sr")s.rfUnsub=onSnapshot(query(collection(db,"refunds"),where("at",">=",Timestamp.fromDate(r[0])),where("at","<",Timestamp.fromDate(r[1])),orderBy("at","desc")),snapshot=>{
    if(my!==s.req)return;s.rf=snapshot.docs.map(d=>d.data()).filter(rfScope);svDraw(k)
  },error=>{console.error(error);if(my===s.req){s.rf=[];svDraw(k)}})
}
function svFilter(k,pay=true){
  const m=pay?$(k+"_m").value:"",q=$(k+"_q").value.trim().toLowerCase();
  return SV[k].rows.filter(r=>inScope(r.shopId)&&(!m||hasPay(r,m))&&(!q||[r.receiptNo,r.customer,r.by,r.payment,r.note,...(r.items||[]).map(i=>i.name+" "+(i.sku||""))].join(" ").toLowerCase().includes(q)))}
const svTime=r=>r.at?.toDate?r.at.toDate().toLocaleString("en-NG",{day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"}):"";
const svSum=(a,f)=>money(a.reduce((x,r)=>x+(f(r)||0),0));
const svMAX=1000;
function rvDraw(){
  const rows=SV.rv.shown=svFilter("rv");
  $("rv_o").innerHTML=`<p class="hint sv">${rows.length} receipt${rows.length===1?"":"s"}, total ${naira(svSum(rows,r=>r.total))}</p><div class="card tbl">`+(rows.length?`<table class="svt"><tr><th>Date</th><th>Receipt</th><th>Customer</th><th>Items</th><th>Payment</th><th>Total</th><th>By</th><th></th></tr>${rows.slice(0,svMAX).map((r,i)=>`<tr><td>${svTime(r)}</td><td>${esc(r.receiptNo)}</td><td>${esc(r.customer||"—")}</td><td class="it">${(r.items||[]).map(x=>`${esc(x.name)} ×${x.qty}`).join(", ")}</td><td>${esc(r.payment)}</td><td><b>${naira(r.total)}</b></td><td>${esc(r.by)}</td><td><button type="button" class="btn sm ghost" data-rc="${i}">Print</button>${canFeature("refunds")?` <button type="button" class="btn sm ghost" data-rf="${esc(r.receiptNo)}">Refund</button>`:""}</td></tr>`).join("")}</table>`+(rows.length>svMAX?`<p class="empty">Showing the first ${svMAX} of ${rows.length}. Narrow the period or search.</p>`:""):'<p class="empty">No receipts found for this period or search.</p>')+"</div>"}
function srDraw(){
  const rows=SV.sr.shown=svFilter("sr"),base=svFilter("sr",false),m=$("sr_m").value;
  const rev=svSum(rows,r=>r.total),n=rows.length;
  const st=(l,v,t="b",c="")=>`<div class="stat ${t} ${c}"><small>${l}</small><b>${v}</b><em>&nbsp;</em></div>`;
  const baseRev=svSum(base,r=>r.total),names=[...new Set([...SV_PAYS,...base.flatMap(r=>r.payments?.length?r.payments.map(x=>x.method):[r.payment]).filter(Boolean)])];
  const pm=names.map(p=>{const a=base.filter(r=>hasPay(r,p)),v=svSum(base,r=>payAmt(r,p));
    return`<button type="button" data-pay="${esc(p)}" class="${m===p?"on":""}"><small>${esc(p)}</small><b>${naira(v)}</b><small>${a.length} sale${a.length===1?"":"s"} · ${baseRev?Math.round(v/baseRev*100):0}%</small></button>`}).join("");
  const staff={};rows.forEach(r=>{const x=staff[r.by||"—"]=staff[r.by||"—"]||{n:0,v:0};x.n++;x.v+=r.total||0});
  const sl=Object.entries(staff).sort((a,b)=>b[1].v-a[1].v);
  $("sr_o").innerHTML=`<div class="stats">${st("Transactions",n,"p")}${st("Revenue",naira(rev))}${st("Average sale",naira(n?money(rev/n):0))}${st("Discounts given",naira(svSum(rows,r=>r.discount)))}${st("Refunds",naira(svSum(SV.sr.rf||[],r=>r.amount)),SV.sr.rf?.length?"warn":"b")}${canFeature("analytics")?st("Gross profit (after refunds)",naira(money(svSum(rows,r=>r.profit)-svSum(SV.sr.rf||[],r=>r.profitLost))),"p"):""}</div>
  <h3>Revenue by payment method <small class="hint">tap one to filter the list</small></h3><div class="pmx">${pm}</div>
  ${sl.length?`<div class="panel" style="margin-bottom:16px;min-height:0"><h4>SALES BY STAFF</h4>${sl.map(([u,x])=>`<div class="li"><span>${esc(u)}<small>${x.n} sale${x.n===1?"":"s"}</small></span><b>${naira(money(x.v))}</b></div>`).join("")}</div>`:""}
  <div class="card tbl">${n?`<table class="svt"><tr><th>Date</th><th>Receipt</th><th>Customer</th><th>Items</th><th>Payment</th><th>Discount</th><th>Total</th><th>By</th><th></th></tr>${rows.slice(0,svMAX).map((r,i)=>`<tr><td>${svTime(r)}</td><td>${esc(r.receiptNo)}</td><td>${esc(r.customer||"—")}</td><td class="it">${(r.items||[]).map(x=>`${esc(x.name)}<small>${x.qty} ${esc(x.packName||"")} × ${naira(x.unitPrice)}</small>`).join("")}</td><td>${esc(r.payment)}</td><td>${r.discount?naira(r.discount):"—"}</td><td><b>${naira(r.total)}</b></td><td>${esc(r.by)}</td><td><button type="button" class="btn sm ghost" data-rc="${i}">Receipt</button>${canFeature("refunds")?` <button type="button" class="btn sm ghost" data-rf="${esc(r.receiptNo)}">Refund</button>`:""}</td></tr>`).join("")}</table>`+(n>svMAX?`<p class="empty">Showing the first ${svMAX} of ${n}. Narrow the period or search.</p>`:""):'<p class="empty">No sales found for this period or search.</p>'}</div>`}
function salesView(){const tab=canFeature("sales")?"pos":canFeature("sales_report")?"sr":"rf";slTab(tab);slListDraw();slCartDraw();if($("sl_p").value)slFill()}
// ---- staff accounts (superadmin only)
const normUser=s=>s.trim().toLowerCase();
const okUser=s=>/^[a-z0-9._-]{3,20}$/.test(s);
const USER_ERR="Username must be 3 to 20 characters: letters, numbers, dot, dash or underscore.";
let U=[];
const accountFeatures=u=>Array.isArray(u.permissions)?u.permissions:u.role==="admin"?FEATURES.map(f=>f.id):DEFAULT_FEATURES;
const featureNames=u=>u.role==="superadmin"?"Owner":(accountFeatures(u).map(id=>FEATURES.find(f=>f.id===id)?.label).filter(Boolean).join(", ")||"None");
const shopNames=u=>{
  if(u.role==="admin"||u.role==="superadmin"||u.allShops===true||!Array.isArray(u.shops))return"All branches";
  const defaultName=supermarketName(SM.find(isDefaultSupermarket));
  const branches=u.shops.map(id=>ALLSH.find(s=>s.id===id)).filter(s=>s&&s.supermarketId!=="default").map(s=>s.name);
  return[ `All branches in ${defaultName}`,...branches].join(", ")
};
const supermarketNames=u=>u.role==="superadmin"||u.allSupermarkets===true||!Array.isArray(u.supermarkets)?"All supermarkets":
  [...new Set([...u.supermarkets,"default"])].map(id=>supermarketName(SM.find(s=>s.id===id))).filter(Boolean).join(", ");
function stPermissionsDraw(selected=NEW_ACCOUNT_FEATURES,locked=false){
  const picked=new Set(selected);
  $("stPermissions").innerHTML=FEATURES.map(f=>`<label><input type="checkbox" class="st_perm" value="${f.id}"${picked.has(f.id)||f.id==="dashboard"?" checked":""}${f.id==="dashboard"||locked?" disabled":""}> ${esc(f.label)}</label>`).join("");
}
const stSupermarketsSelected=()=>[...document.querySelectorAll("#stSupermarkets input:checked")].map(i=>i.value);
function stSupermarketsDraw(all=false,selected=[supermarketId]){
  $("st_allSupermarkets").checked=all;
  $("stSupermarkets").innerHTML=allowedSupermarkets().map(s=>{
    const required=s.id==="default";
    return`<label><input type="checkbox" class="st_sm" value="${s.id}"${selected.includes(s.id)||required?" checked":""}${all||required?" disabled":""}> ${esc(supermarketName(s))}${required?" <small>Required</small>":""}</label>`
  }).join("")||'<small class="hint">No supermarkets are available.</small>';
}
function stAccessDraw(all=false,sel=[]){
  $("st_all").checked=all;
  const selectedSupermarkets=new Set($("st_allSupermarkets").checked?allowedSupermarkets().map(s=>s.id):stSupermarketsSelected());
  const branches=ALLSH.filter(s=>selectedSupermarkets.has(s.supermarketId));
  $("stShops").innerHTML=branches.length?branches.map(s=>{
    const required=s.supermarketId==="default";
    return`<label><input type="checkbox" class="st_s" value="${s.id}"${sel.includes(s.id)||required?" checked":""}${all||required?" disabled":""}${required?' data-default-branch="true"':""}> ${esc(s.name)} <small>${esc(SM.find(x=>x.id===s.supermarketId)?.name||"")}${required?" · Required":""}</small></label>`
  }).join(""):'<small class="hint">No branches in the selected supermarkets yet.</small>';
}
function stFormReset(){$("stForm").reset();$("st_id").value="";$("st_pw").required=true;$("st_pwl").hidden=false;$("st_email").disabled=false;$("st_all").disabled=false;$("st_allSupermarkets").disabled=false;$("stSave").textContent="Create account";$("stCancel").hidden=true;stSupermarketsDraw(false,[supermarketId]);stPermissionsDraw();stAccessDraw(false,[])}
$("st_all").onchange=()=>document.querySelectorAll("#stShops input").forEach(i=>{
  const required=i.dataset.defaultBranch==="true";
  i.disabled=$("st_all").checked||required;
  i.checked=required?true:$("st_all").checked?false:i.checked
});
$("st_allSupermarkets").onchange=()=>{const all=$("st_allSupermarkets").checked;document.querySelectorAll("#stSupermarkets input").forEach(i=>i.disabled=all);stAccessDraw($("st_all").checked,[])};
$("stSupermarkets").addEventListener("change",()=>{const selected=new Set(stSupermarketsSelected());document.querySelectorAll("#stShops input").forEach(i=>{if(!ALLSH.some(s=>s.id===i.value&&selected.has(s.supermarketId)))i.checked=false});stAccessDraw($("st_all").checked,[...document.querySelectorAll("#stShops input:checked")].map(i=>i.value))});
$("stCancel").onclick=stFormReset;
async function staffView(){
  const s=await getDocs(collection(db,"users"));
  const supermarketOptions=allowedSupermarkets();
  const branches=await Promise.all(supermarketOptions.map(sm=>getDocs(firestoreQuery(collection(db,"shops"),where("supermarketId","==",sm.id)))));
  ALLSH=branches.flatMap((snap,i)=>snap.docs.map(d=>({id:d.id,...d.data(),supermarketId:supermarketOptions[i].id})));
  U=s.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>String(a.name||a.email||"").localeCompare(String(b.name||b.email||"")));
  if(!$("st_id").value){stSupermarketsDraw($("st_allSupermarkets").checked,stSupermarketsSelected().length?stSupermarketsSelected():[supermarketId]);stAccessDraw($("st_all").checked,[...document.querySelectorAll("#stShops input:checked")].map(i=>i.value));stPermissionsDraw()}
  $("stList").innerHTML=U.length?"<table><tr><th>Name</th><th>Username</th><th>Email</th><th>Features</th><th>Supermarkets</th><th>Branches</th><th>Status</th><th></th></tr>"+U.map(u=>{const me=u.id===user.uid,off=u.active===false;
    return `<tr><td>${esc(u.name||"—")}</td><td>${esc(u.username||"—")}</td><td>${esc(u.synthetic?"(none)":u.email||"—")}</td><td style="white-space:normal">${esc(featureNames(u))}</td><td style="white-space:normal">${esc(supermarketNames(u))}</td><td style="white-space:normal">${esc(shopNames(u))}</td>
    <td><span class="tag ${off?"t-bad":"t-ok"}">${off?"Deactivated":"Active"}</span></td>
    <td><button class="btn sm ghost" data-ed="${u.id}">Edit</button> ${!u.username?`<button class="btn sm ghost" data-un="${u.id}">Set username</button> `:""}${u.email&&!u.synthetic?`<button class="btn sm ghost" data-rs="${u.id}">Reset password email</button> `:""}${me?"You":`<button class="btn sm ghost" data-tg="${u.id}">${off?"Reactivate":"Deactivate"}</button>`}</td></tr>`}).join("")+"</table>":'<p class="empty">No accounts yet.</p>';
  const q=a=>$("stList").querySelectorAll(a);
  q("[data-ed]").forEach(b=>b.onclick=()=>{const u=U.find(x=>x.id===b.dataset.ed);
    $("st_id").value=u.id;$("st_name").value=u.name||"";$("st_user").value=u.username||"";$("st_email").value=u.synthetic?"":u.email||"";$("st_email").disabled=true;
    $("st_pw").required=false;$("st_pw").value="";$("st_pwl").hidden=true;
    stPermissionsDraw(accountFeatures(u),u.role==="superadmin"||u.id===user.uid);
    const allSupermarkets=u.allSupermarkets===true||!Array.isArray(u.supermarkets),supermarkets=allSupermarkets?[]:u.supermarkets;
    stSupermarketsDraw(allSupermarkets,supermarkets);
    const all=u.allShops===true||!Array.isArray(u.shops);stAccessDraw(all,all?[]:u.shops);
    if(u.role==="superadmin"||u.id===user.uid){$("st_all").disabled=true;$("st_allSupermarkets").disabled=true;document.querySelectorAll("#stShops input,#stSupermarkets input").forEach(i=>i.disabled=true)}
    $("stSave").textContent="Save changes";$("stCancel").hidden=false;scrollTo(0,0)});
  q("[data-tg]").forEach(b=>b.onclick=()=>guard(b,async()=>{
    const u=U.find(x=>x.id===b.dataset.tg),off=u.active!==false;
    if(!confirm(`${off?"Deactivate":"Reactivate"} ${u.name||u.username||u.email}?`))return;
    await runTx(async t=>t.update(doc(db,"users",u.id),{active:!off}));
    await staffView();toast(off?"Account deactivated":"Account reactivated")}));
  q("[data-rs]").forEach(b=>b.onclick=()=>guard(b,async()=>{
    const u=U.find(x=>x.id===b.dataset.rs);await sendPasswordResetEmail(auth,u.email);toast("Reset email sent to "+u.email)}));
  q("[data-un]").forEach(b=>b.onclick=()=>guard(b,async()=>{
    const u=U.find(x=>x.id===b.dataset.un),n=normUser(prompt("Username for "+(u.name||u.email||"this account"))||"");
    if(!n)return;if(!okUser(n))throw new Error(USER_ERR);
    await runTx(async t=>{
      if((await t.get(doc(db,"usernames",n))).exists())throw new Error("That username is taken.");
      t.set(doc(db,"usernames",n),{uid:u.id,email:u.email});
      t.update(doc(db,"users",u.id),{username:n})});
    await staffView();toast("Username saved")}));
}
$("stForm").onsubmit=e=>{e.preventDefault();guard($("stSave"),async()=>{
  const id=$("st_id").value,name=$("st_name").value.trim(),un=normUser($("st_user").value),em=$("st_email").value.trim().toLowerCase(),pw=$("st_pw").value;
  if(!okUser(un))throw new Error(USER_ERR);
  const permissions=[...document.querySelectorAll("#stPermissions input:checked")].map(i=>i.value);
  const allSupermarkets=$("st_allSupermarkets").checked,supermarkets=allSupermarkets?[]:[...new Set([...stSupermarketsSelected(),"default"])];
  if(!allSupermarkets&&!supermarkets.length)throw new Error("Select at least one supermarket, or tick All supermarkets.");
  const all=$("st_all").checked,shops=all?[]:[...document.querySelectorAll("#stShops input:checked")].map(i=>i.value);
  const selectedSupermarkets=allSupermarkets?allowedSupermarkets().map(s=>s.id):supermarkets;
  if(!all&&ALLSH.some(s=>selectedSupermarkets.includes(s.supermarketId))&&!shops.length)throw new Error("Tick at least one branch, or tick All branches.");
  const access={allShops:all,shops,allSupermarkets,supermarkets};
  if(id){
    const u=U.find(x=>x.id===id);if(!u)throw new Error("Account not found.");
    const sup=u.role==="superadmin",upd=sup?{name,allShops:true,shops:[],allSupermarkets:true}:{name,role:"custom",permissions,...access},changed=un!==(u.username||"");
    if(changed)upd.username=un;
    await runTx(async t=>{
      if(changed&&(await t.get(doc(db,"usernames",un))).exists())throw new Error("That username is taken.");
      if(changed){if(u.username)t.delete(doc(db,"usernames",u.username));t.set(doc(db,"usernames",un),{uid:u.id,email:u.email})}
      t.update(doc(db,"users",u.id),upd)});
    stFormReset();await staffView();toast("Account updated");return}
  if(pw.length<6)throw new Error("Password must be at least 6 characters.");
  if((await getDoc(doc(db,"usernames",un))).exists())throw new Error("That username is taken.");
  const synthetic=!em,email=em||`${un}@staff.derhymes.app`;
  let uid;
  try{uid=(await createUserWithEmailAndPassword(auth2,email,pw)).user.uid}
  catch(err){throw new Error(err.code==="auth/email-already-in-use"?"That email already has an account.":err.message)}
  finally{await signOut(auth2).catch(()=>{})}
  await runTx(async t=>{
    t.set(doc(db,"users",uid),{name,username:un,email,synthetic,role:"custom",permissions,...access,active:true,createdAt:serverTimestamp()});
    t.set(doc(db,"usernames",un),{uid,email})});
  stFormReset();await staffView();toast("Account created")})};

// ---- biometric login (WebAuthn + PRF). The password is stored encrypted on this device only.
const BIO_KEY="dr_bio_v1",bu8=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
const b64=u=>btoa(String.fromCharCode(...new Uint8Array(u)));
const bioSalt=new TextEncoder().encode("de-rhymes-stock-console-bio-v1");
const bioRec=()=>{try{return JSON.parse(localStorage.getItem(BIO_KEY))}catch{return null}};
const bioSupported=async()=>!!(window.PublicKeyCredential&&await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(()=>false));
const bioAesKey=async prf=>crypto.subtle.importKey("raw",await crypto.subtle.digest("SHA-256",prf),"AES-GCM",false,["encrypt","decrypt"]);
async function bioPrf(credId){ // asks for Face ID / fingerprint and returns the device-bound secret
  const a=await navigator.credentials.get({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),rpId:location.hostname,
    allowCredentials:credId?[{type:"public-key",id:credId}]:[],userVerification:"required",timeout:60000,
    extensions:{prf:{eval:{first:bioSalt}}}}});
  const r=a.getClientExtensionResults().prf?.results?.first;
  if(!r)throw new Error("This browser or device does not support biometric login. Please update it or use your password.");
  return{prf:r,id:new Uint8Array(a.rawId)}}
async function bioEnable(){
  if(!await bioSupported())throw new Error("This device has no Face ID or fingerprint available.");
  const pw=prompt("Enter your password to turn on biometric login on this device");if(!pw)return;
  try{await signInWithEmailAndPassword(auth,user.email,pw)}catch{throw new Error("Wrong password.")}
  const cred=await navigator.credentials.create({publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),
    rp:{name:"De Rhymes Stock Console",id:location.hostname},
    user:{id:new TextEncoder().encode(user.uid).slice(0,64),name:user.email,displayName:user.email},
    pubKeyCredParams:[{type:"public-key",alg:-7},{type:"public-key",alg:-257}],
    authenticatorSelection:{authenticatorAttachment:"platform",userVerification:"required",residentKey:"preferred"},
    timeout:60000,extensions:{prf:{}}}});
  const id=new Uint8Array(cred.rawId),{prf}=await bioPrf(id); // second prompt reads the secret
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ct=await crypto.subtle.encrypt({name:"AES-GCM",iv},await bioAesKey(prf),new TextEncoder().encode(JSON.stringify({e:user.email,p:pw})));
  localStorage.setItem(BIO_KEY,JSON.stringify({id:b64(id),iv:b64(iv),ct:b64(ct)}));
  bioUi();toast("Biometric login turned on for this device")}
async function bioSignIn(){
  const rec=bioRec();if(!rec)return;
  const {prf}=await bioPrf(bu8(rec.id));
  const pt=await crypto.subtle.decrypt({name:"AES-GCM",iv:bu8(rec.iv)},await bioAesKey(prf),bu8(rec.ct));
  const c=JSON.parse(new TextDecoder().decode(pt));
  await signInWithEmailAndPassword(auth,c.e,c.p)}
function bioUi(){
  $("bioLogin").hidden=!bioRec();
  const t=$("bioToggle");t.hidden=!user;t.textContent=bioRec()?"Turn off biometric login":"Turn on biometric login"}
$("bioLogin").onclick=()=>guard($("bioLogin"),async()=>{
  try{await bioSignIn()}
  catch(e){if(e.name==="NotAllowedError")return; // cancelled
    if(e.code?.startsWith("auth/")){localStorage.removeItem(BIO_KEY);bioUi();throw new Error("Your password has changed. Sign in with it once, then turn biometric login on again.")}
    throw e}});
$("bioToggle").onclick=()=>guard($("bioToggle"),async()=>{
  if(bioRec()){localStorage.removeItem(BIO_KEY);bioUi();toast("Biometric login turned off");return}
  try{await bioEnable()}catch(e){if(e.name==="NotAllowedError")return;throw e}});
onAuthStateChanged(auth,bioUi);
bioUi();
// ---- online / offline status and sync
function netUi(pending){const n=$("net");
  if(!navigator.onLine){n.hidden=false;n.className="net off";n.textContent="Offline: changes are saved on this device and will sync later"}
  else if(pending){n.hidden=false;n.className="net sync";n.textContent="Syncing…"}
  else n.hidden=true}
window.addEventListener("offline",()=>netUi());
window.addEventListener("online",async()=>{netUi(true);
  try{await waitForPendingWrites(db);toast("Back online. Everything is synced.")}catch(e){console.error(e)}
  netUi();try{await load()}catch{}});
netUi();
// ================= split payments =================
const PAYM=["Cash","Transfer","POS","Credit (pay later)"];
function payRow(m="Cash",amt=""){const d=document.createElement("div");d.className="payrow";
  d.innerHTML=`<select class="py_m">${PAYM.map(x=>`<option${x===m?" selected":""}>${esc(x)}</option>`).join("")}</select><input class="py_a" type="number" min="0" step="0.01" placeholder="Amount (₦)" value="${esc(amt)}"><button type="button" class="btn ghost sm py_x" aria-label="Remove payment">×</button>`;
  $("slPays").append(d);payUi()}
function payUi(){const rs=document.querySelectorAll("#slPays .payrow");
  rs.forEach(r=>r.querySelector(".py_x").hidden=rs.length<2);
  if(rs[0])rs[0].querySelector(".py_a").placeholder=rs.length<2?"Amount (blank = full total)":"Amount (₦)"}
function payReset(){$("slPays").innerHTML="";payRow()}
function readPays(total){
  const rs=[...document.querySelectorAll("#slPays .payrow")].map(r=>({method:r.querySelector(".py_m").value,raw:r.querySelector(".py_a").value,amount:money(parseFloat(r.querySelector(".py_a").value)||0)}));
  if(rs.length===1&&rs[0].raw==="")rs[0].amount=total;
  return rs}
$("slAddPay").onclick=()=>{payRow("Transfer");slSum()};
$("slPays").addEventListener("click",e=>{const x=e.target.closest(".py_x");if(x){x.closest(".payrow").remove();payUi();slSum()}});
function payAmt(r,p){return r.payments?.length?money(r.payments.filter(x=>x.method===p).reduce((s,x)=>s+x.amount,0)):(r.payment===p?(r.total||0):0)}
function hasPay(r,p){return payAmt(r,p)>0||r.payment===p}
function payTxt(s){
  const ch=s.change?`<tr><td>Change</td><td>${naira(s.change)}</td></tr>`:"";
  return s.payments?.length>1?s.payments.map(p=>`<tr><td>Paid by ${esc(p.method)}</td><td>${naira(p.amount)}</td></tr>`).join("")+ch:`<tr><td>Paid by</td><td>${esc(s.payment)}</td></tr>`+ch}
payReset();

// ================= returns and refunds (admins) =================
let RFS=null;
const rfRatio=s=>s.subtotal>0?s.total/s.subtotal:1;
async function rfView(){
  $("slRf").innerHTML=`<div class="card grid"><label>Find a receipt<input id="rf_q" placeholder="Receipt number, e.g. S20260101-ABCD" autocomplete="off"></label><div class="row"><button type="button" id="rf_go" class="btn">Find sale</button></div></div><div id="rf_sale"></div><div id="rf_list" class="card tbl"></div>`;
  $("rf_go").onclick=()=>rfFind($("rf_q").value);
  $("rf_q").onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();rfFind($("rf_q").value)}};
  RFS=null;await rfHistory()}
async function rfHistory(){
  try{const q=await getDocs(query(collection(db,"refunds"),orderBy("at","desc"),limit(200))),rows=q.docs.map(d=>d.data()).filter(rfScope).slice(0,50);
    $("rf_list").innerHTML="<h4>RECENT REFUNDS</h4>"+(rows.length?`<table><tr><th>Date</th><th>Refund</th><th>Receipt</th><th>Items</th><th>Reason</th><th>Method</th><th>Amount</th><th>By</th></tr>${rows.map(r=>`<tr><td>${svTime(r)}</td><td>${esc(r.refundNo)}</td><td>${esc(r.receiptNo)}</td><td style="white-space:normal">${(r.items||[]).map(i=>`${esc(i.name)} ×${i.qty}${i.restocked?"":" (damaged)"}`).join(", ")}</td><td>${esc(r.reason)}</td><td>${esc(r.method)}</td><td><b>${naira(r.amount)}</b></td><td>${esc(r.by)}</td></tr>`).join("")}</table>`:'<p class="empty">No refunds yet.</p>')}
  catch(e){console.error(e);$("rf_list").innerHTML='<h4>RECENT REFUNDS</h4><p class="empty">Could not load refunds. Check the Firestore rules for the refunds collection.</p>'}}
async function rfFind(no){
  no=String(no||"").trim().toUpperCase();if(!no)return;
  let s;
  try{s=await getDocs(query(collection(db,"sales"),where("receiptNo","==",no)))}
  catch(e){console.error(e);toast("Could not look up that receipt: "+(e.code||e.message),true);return}
  if(s.empty){$("rf_sale").innerHTML='<p class="err">No sale found with that receipt number.</p>';RFS=null;return}
  const sale={id:s.docs[0].id,...s.docs[0].data()},ret={};let refunded=0;
  if(shop&&sale.shopId&&sale.shopId!==shop){$("rf_sale").innerHTML='<p class="err">That receipt belongs to another shop. Switch to that shop (or All shops) in the left menu to refund it.</p>';RFS=null;return}
  try{const r=await getDocs(query(collection(db,"refunds"),where("saleId","==",sale.id)));
    r.docs.forEach(d=>{const x=d.data();refunded+=x.amount||0;(x.items||[]).forEach(i=>ret[i.idx]=r6((ret[i.idx]||0)+i.qty))})}
  catch(e){console.error(e);toast("Could not read earlier refunds ("+(e.code||e.message)+"). Check the Firestore rules for refunds.",true);return}
  RFS={sale,ret,refunded:money(refunded)};rfDraw()}
function rfDraw(){
  const {sale,ret,refunded}=RFS;
  $("rf_sale").innerHTML=`<div class="card tbl"><h4>RECEIPT ${esc(sale.receiptNo)} · ${svTime(sale)} · ${naira(sale.total)} · ${esc(sale.payment)}${sale.customer?" · "+esc(sale.customer):""}</h4>
  <table><tr><th>Item</th><th>Sold</th><th>Already returned</th><th>Return qty</th><th>Condition</th></tr>${sale.items.map((i,k)=>{const left=r6(i.qty-(ret[k]||0));
    return`<tr data-k="${k}"><td>${esc(i.name)}<small class="hint">${esc(i.packName)} @ ${naira(i.unitPrice)}</small></td><td>${i.qty}</td><td>${ret[k]||0}</td><td><input class="rf_q" type="number" min="0" max="${left}" step="any" value="0"${left<=0?" disabled":""}></td><td><select class="rf_c"><option value="ok">Resellable, put back in stock</option><option value="bad">Damaged, do not restock</option></select></td></tr>`}).join("")}</table></div>
  <div class="card grid">
    <label>Refund method<select id="rf_m"><option>Cash</option><option>Transfer</option><option>POS</option><option>None (exchange or credit note)</option></select></label>
    <label>Reason<select id="rf_r"><option>Customer changed mind</option><option>Wrong item</option><option>Defective or damaged</option><option>Expired product</option><option>Overcharged</option><option>Other</option></select></label>
    <label>Note <small>required if reason is Other</small><input id="rf_n"></label>
    <label>Refund amount (₦) <small>auto-calculated from returned items after any discount, you can edit it</small><input id="rf_a" type="number" min="0" step="0.01"></label>
    <div class="row"><button type="button" id="rf_do" class="btn">Process refund</button></div>
  </div><p class="hint">${refunded?`Already refunded on this receipt: ${naira(refunded)}. `:""}Resellable items go back into the batches they were sold from.</p>`;
  $("rf_sale").oninput=e=>{if(e.target.classList.contains("rf_q"))rfCalc()};
  $("rf_do").onclick=()=>guard($("rf_do"),rfSubmit)}
function rfCalc(){const {sale}=RFS;let v=0;
  document.querySelectorAll("#rf_sale tr[data-k]").forEach(tr=>{v+=(parseFloat(tr.querySelector(".rf_q").value)||0)*sale.items[+tr.dataset.k].unitPrice});
  $("rf_a").value=money(v*rfRatio(sale))||""}
async function rfSubmit(){
  if(!canFeature("refunds"))throw new Error("You do not have permission to process refunds.");
  const {sale,ret,refunded}=RFS;
  const lines=[...document.querySelectorAll("#rf_sale tr[data-k]")].map(tr=>({k:+tr.dataset.k,q:parseFloat(tr.querySelector(".rf_q").value)||0,ok:tr.querySelector(".rf_c").value==="ok"})).filter(l=>l.q>0);
  if(!lines.length)throw new Error("Enter the quantity being returned for at least one item.");
  for(const l of lines){const i=sale.items[l.k],left=r6(i.qty-(ret[l.k]||0));if(l.q>left+1e-9)throw new Error(`You can only return ${left} more of ${i.name}.`)}
  const amount=money(num("rf_a")),reason=$("rf_r").value,note=$("rf_n").value.trim(),method=$("rf_m").value;
  if(amount<0)throw new Error("Refund amount cannot be negative.");
  const room=money(sale.total-refunded);
  if(amount>room+0.01)throw new Error(`Refund cannot be more than ${naira(room)}, the amount left on this receipt.`);
  if(reason==="Other"&&!note)throw new Error("Add a note explaining the refund.");
  if(!confirm(`Refund ${naira(amount)} (${method}) for receipt ${sale.receiptNo}?`))return;
  // work out which batches the returned goods go back to (sold minus already returned, per batch)
  const mq=await getDocs(query(collection(db,"movements"),where("saleId","==",sale.id))),cap={};
  mq.docs.forEach(d=>{const m=d.data();if(m.batchId){const key=m.productId+"|"+m.batchId;cap[key]=r6((cap[key]||0)-m.qty)}});
  const refundNo="R"+slNo().slice(1),plan=[],items=[];let costBack=0,writeOff=0;
  for(const l of lines){const i=sale.items[l.k],base=r6(l.q*i.packQty),cost=(prodOf(i.productId)?.cost||0)*base;
    if(l.ok){costBack+=cost;let need=base;
      for(const key of Object.keys(cap)){if(need<=0)break;const [pid,bid]=key.split("|");if(pid!==i.productId||cap[key]<=0)continue;
        const take=Math.min(need,cap[key]);cap[key]=r6(cap[key]-take);need=r6(need-take);plan.push({pid,bid,qty:take})}
      if(need>0)plan.push({pid:i.productId,bid:null,qty:need})}
    else writeOff+=cost;
    items.push({idx:l.k,productId:i.productId,name:i.name,sku:i.sku||"",unit:i.unit,packName:i.packName,packQty:i.packQty,qty:l.q,baseQty:base,unitPrice:i.unitPrice,lineTotal:money(l.q*i.unitPrice),restocked:l.ok})}
  costBack=money(costBack);writeOff=money(writeOff);
  const rref=doc(collection(db,"refunds")),pids=[...new Set(plan.map(x=>x.pid))],bids=[...new Set(plan.filter(x=>x.bid).map(x=>x.bid))];
  await runTx(async t=>{
    const PD={},BT={};
    for(const pid of pids){const s=await t.get(doc(db,"products",pid));if(!s.exists())throw new Error("A returned product no longer exists.");PD[pid]={ref:s.ref,stock:s.data().stock,start:s.data().stock}}
    for(const id of bids){const s=await t.get(doc(db,"batches",id));BT[id]=s.exists()?{ref:s.ref,left:s.data().qtyRemaining,start:s.data().qtyRemaining}:null}
    plan.forEach(x=>{PD[x.pid].stock=r6(PD[x.pid].stock+x.qty);const b=x.bid&&BT[x.bid];if(b)b.left=r6(b.left+x.qty);
      t.set(doc(collection(db,"movements")),{productId:x.pid,batchId:b?x.bid:null,qty:x.qty,reason:"Return",note:`Refund ${refundNo} for ${sale.receiptNo}`,ref:refundNo,saleId:sale.id,by:user.email,at:nowTs()})});
    pids.forEach(pid=>t.update(PD[pid].ref,{stock:increment(r6(PD[pid].stock-PD[pid].start)),updatedAt:serverTimestamp()}));
    Object.values(BT).forEach(b=>{if(b)t.update(b.ref,{qtyRemaining:increment(r6(b.left-b.start))})});
    t.set(rref,{refundNo,shopId:sale.shopId||shop||"",saleId:sale.id,saleBy:sale.by||"Unknown",receiptNo:sale.receiptNo,customer:sale.customer||"",items,amount,method,reason,note,costBack,writeOff,profitLost:money(amount-costBack),by:user.email,at:nowTs()})});
  await load();toast(`Refund ${refundNo} recorded: ${naira(amount)}`);
  await rfFind(sale.receiptNo);rfHistory()}

// ================= accounting =================
let acReq=0;
function accountingView(){
  if(!$("ac_from").value){const now=new Date();$("ac_from").value=ymd(new Date(now.getFullYear(),now.getMonth(),1))}
  if(!$("ac_to").value)$("ac_to").value=ymd(new Date());
  $("ac_run").onclick=accountingLoad;
  accountingLoad()
}
async function accountingLoad(){
  if(!canFeature("accounting"))return;
  const from=$("ac_from").value,to=$("ac_to").value,my=++acReq;
  if(!from||!to){$("ac_reports").innerHTML='<p class="empty">Choose both report dates.</p>';return}
  let start=fromYmd(from),end=fromYmd(to);
  if(end<start)[start,end]=[end,start];
  end=new Date(end.getFullYear(),end.getMonth(),end.getDate()+1);
  $("ac_range").textContent=`${start.toLocaleDateString("en-NG")} to ${new Date(end-1).toLocaleDateString("en-NG")}`;
  $("ac_summary").innerHTML="";$("ac_reports").innerHTML='<p class="empty">Loading accounting data…</p>';
  const supermarkets=allowedSupermarkets();
  const branchAllowed=(id,supermarketId)=>!id||isAdmin()||ACC.all||supermarketId==="default"||ACC.shops.includes(id);
  try{
    const records=await Promise.all(supermarkets.map(async sm=>{
      const read=name=>getDocs(firestoreQuery(collection(db,name),
        where("supermarketId","==",sm.id),where("at",">=",Timestamp.fromDate(start)),
        where("at","<",Timestamp.fromDate(end)),orderBy("at","desc")));
      const [sales,refunds,branches]=await Promise.all([read("sales"),read("refunds"),
        getDocs(firestoreQuery(collection(db,"shops"),where("supermarketId","==",sm.id)))]);
      return{sm,sales:sales.docs.map(d=>({id:d.id,...d.data()})),
        refunds:refunds.docs.map(d=>d.data()),branches:branches.docs.map(d=>({id:d.id,...d.data()}))}
    }));
    if(my!==acReq)return;
    const maps={supermarket:new Map(),branch:new Map(),person:new Map()},total={revenue:0,cost:0,profit:0,sales:0,refunds:0};
    const add=(bucket,key,label,type,value)=>{
      if(!bucket.has(key))bucket.set(key,{label,revenue:0,cost:0,profit:0,sales:0,refunds:0});
      const row=bucket.get(key);row.revenue+=value.revenue;row.cost+=value.cost;row.profit+=value.profit;row[type]++;
    };
    records.forEach(({sm,sales,refunds,branches})=>{
      const branchNames=new Map(branches.map(s=>[s.id,s.name]));
      sales.filter(s=>branchAllowed(s.shopId,sm.id)).forEach(s=>{
        const value={revenue:Number(s.total)||0,cost:Number(s.costTotal)||0,profit:Number(s.profit)||0};
        total.revenue+=value.revenue;total.cost+=value.cost;total.profit+=value.profit;total.sales++;
        add(maps.supermarket,sm.id,sm.name,"sales",value);
        const branchKey=s.shopId||"unassigned",branchName=branchNames.get(s.shopId)||"Unassigned";
        add(maps.branch,`${sm.id}:${branchKey}`,`${sm.name} · ${branchName}`,"sales",value);
        add(maps.person,s.by||"Unknown",s.by||"Unknown","sales",value)
      });
      refunds.filter(r=>branchAllowed(r.shopId,sm.id)).forEach(r=>{
        const value={revenue:-(Number(r.amount)||0),cost:-(Number(r.costBack)||0),profit:-(Number(r.profitLost)||0)};
        total.revenue+=value.revenue;total.cost+=value.cost;total.profit+=value.profit;total.refunds++;
        add(maps.supermarket,sm.id,sm.name,"refunds",value);
        const branchKey=r.shopId||"unassigned",branchName=branchNames.get(r.shopId)||"Unassigned";
        add(maps.branch,`${sm.id}:${branchKey}`,`${sm.name} · ${branchName}`,"refunds",value);
        const person=r.saleBy||r.by||"Unknown";
        add(maps.person,person,person,"refunds",value)
      })
    });
    const card=(label,value,detail)=>`<div class="stat"><small>${label}</small><b>${naira(value)}</b><em>${detail}</em></div>`;
    $("ac_summary").innerHTML=card("Net revenue",total.revenue,`${total.sales} sales · ${total.refunds} refunds`)+card("Net cost of goods",total.cost,"after restocked returns")+card("Net profit",total.profit,"sales profit less refunds");
    const render=(title,map)=>`<div class="panel wide"><h4>${title}</h4>${map.size?`<table><tr><th>Name</th><th>Sales</th><th>Refunds</th><th>Net revenue</th><th>Net cost</th><th>Net profit</th></tr>${[...map.values()].sort((a,b)=>a.label.localeCompare(b.label)).map(r=>`<tr><td>${esc(r.label)}</td><td>${r.sales}</td><td>${r.refunds}</td><td>${naira(r.revenue)}</td><td>${naira(r.cost)}</td><td><b>${naira(r.profit)}</b></td></tr>`).join("")}</table>`:'<p class="empty">No records in this period.</p>'}</div>`;
    $("ac_reports").innerHTML=render("By supermarket",maps.supermarket)+render("By branch",maps.branch)+render("By person",maps.person)
  }catch(e){console.error(e);if(my===acReq)$("ac_reports").innerHTML='<p class="empty">Could not load accounting data. Check your connection, Firestore rules, and indexes.</p>'}
}
$("ac_from").onchange=accountingLoad;$("ac_to").onchange=accountingLoad;

// ================= analytics (admins) =================
let anReq=0;
function anView(){
  if(!$("an_p")){$("analytics").innerHTML=`<div class="card grid"><label>Period<select id="an_p"><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option></select></label></div><p class="hint">Profit per product is estimated using each product's current average cost. Totals use the exact profit saved with every sale.</p><div id="an_o"></div>`;
    $("an_p").onchange=anLoad}
  anLoad()}
async function anLoad(){
  const days=+$("an_p").value,now=new Date(),from=new Date(now.getFullYear(),now.getMonth(),now.getDate()-days+1),my=++anReq;
  $("an_o").innerHTML='<p class="empty">Loading…</p>';
  try{const q=c=>getDocs(query(collection(db,c),where("at",">=",Timestamp.fromDate(from)),orderBy("at","desc")));
    const [s,r,m]=await Promise.all([q("sales"),q("refunds").catch(()=>({docs:[]})),q("movements")]);
    if(my!==anReq)return;
    anDraw(s.docs.map(d=>d.data()).filter(x=>inScope(x.shopId)),r.docs.map(d=>d.data()).filter(rfScope),m.docs.map(d=>d.data()).filter(x=>!shop||prodOf(x.productId)),days)}
  catch(e){console.error(e);if(my===anReq)$("an_o").innerHTML='<p class="empty">Could not load analytics. Check your connection and Firestore rules.</p>'}}
function anDraw(S,R,M,days){
  const cost=p=>prodOf(p)?.cost||0,A={},g=id=>A[id]=A[id]||{u:0,rev:0,cost:0};
  S.forEach(x=>{const k=rfRatio(x);(x.items||[]).forEach(i=>{const a=g(i.productId);a.u+=i.baseQty;a.rev+=i.lineTotal*k;a.cost+=cost(i.productId)*i.baseQty})});
  R.forEach(x=>{const tl=(x.items||[]).reduce((s,i)=>s+i.lineTotal,0)||1;(x.items||[]).forEach(i=>{const a=g(i.productId);a.u-=i.baseQty;a.rev-=x.amount*i.lineTotal/tl;if(i.restocked)a.cost-=cost(i.productId)*i.baseQty})});
  const rows=P.map(p=>{const a=A[p.id]||{u:0,rev:0,cost:0},rate=a.u/days,profit=a.rev-a.cost;
    return{p,u:r6(a.u),rev:a.rev,profit,margin:a.rev>0?profit/a.rev*100:null,rate,left:rate>0?p.stock/rate:Infinity}});
  const sold=rows.filter(r=>r.u>0),dead=rows.filter(r=>r.u<=0&&r.p.stock>0);
  const rev=svSum(S,x=>x.total)-svSum(R,x=>x.amount),prof=svSum(S,x=>x.profit)-svSum(R,x=>x.profitLost),units=r6(sold.reduce((s,r)=>s+r.u,0));
  // damages and other removals
  const LOSS=["Damaged","Expired","Missing","Theft or loss"],dm={},dp={};
  M.filter(x=>x.qty<0&&x.reason!=="Sale").forEach(x=>{const v=-x.qty*cost(x.productId),d=dm[x.reason]=dm[x.reason]||{u:0,v:0};d.u+=-x.qty;d.v+=v;
    if(LOSS.includes(x.reason)){const q=dp[x.productId]=dp[x.productId]||{u:0,v:0};q.u+=-x.qty;q.v+=v}});
  R.forEach(x=>(x.items||[]).filter(i=>!i.restocked).forEach(i=>{const v=cost(i.productId)*i.baseQty,d=dm["Returned damaged"]=dm["Returned damaged"]||{u:0,v:0};d.u+=i.baseQty;d.v+=v;
    const q=dp[i.productId]=dp[i.productId]||{u:0,v:0};q.u+=i.baseQty;q.v+=v}));
  const lossVal=money(Object.entries(dm).filter(([k])=>LOSS.includes(k)||k==="Returned damaged").reduce((s,[,d])=>s+d.v,0));
  // expiry
  const lb=live(B).filter(b=>b.expiry),ex=lb.filter(b=>daysTo(b)<0),sn=lb.filter(b=>daysTo(b)>=0&&daysTo(b)<=batchWindow(b)),bv=a=>money(a.reduce((s,b)=>s+b.qtyRemaining*(b.unitCost||0),0));
  // weekday revenue, payment mix, categories
  const wd=Array(7).fill(0);S.forEach(x=>{const t=x.at?.toDate();if(t)wd[t.getDay()]+=x.total||0});
  const cat={};rows.forEach(r=>{const category=productCategory(r.p),c=cat[category]=cat[category]||{rev:0,profit:0};c.rev+=r.rev;c.profit+=r.profit});
  const st=(l,v,sub,t="b",c="")=>`<div class="stat ${t} ${c}"><small>${l}</small><b>${v}</b><em>${sub||"&nbsp;"}</em></div>`;
  const pn=(h,body,w)=>`<div class="panel${w?" wide":""}"><h4>${h}</h4>${body||'<p class="empty">Nothing to show.</p>'}</div>`;
  const li=(a,f)=>a.map(f).join("");
  const dl=r=>isFinite(r.left)?(r.left<1?"under 1 day":Math.round(r.left)+" days"):"—";
  const fast=[...sold].sort((a,b)=>b.u-a.u).slice(0,8);
  const reorder=sold.filter(r=>r.left<=14).sort((a,b)=>a.left-b.left).slice(0,8);
  const slow=rows.filter(r=>r.p.stock>0).sort((a,b)=>a.u-b.u).slice(0,8);
  const top=[...sold].sort((a,b)=>b.profit-a.profit).slice(0,8);
  const low=[...sold].sort((a,b)=>(a.margin??-999)-(b.margin??-999)).slice(0,8);
  const pays=PAYM.map(m=>[m,svSum(S,x=>payAmt(x,m))]).filter(x=>x[1]>0),pmax=Math.max(1,...pays.map(x=>x[1]));
  const dmRows=Object.entries(dm).sort((a,b)=>b[1].v-a[1].v),dpRows=Object.entries(dp).sort((a,b)=>b[1].v-a[1].v).slice(0,6);
  $("an_o").innerHTML=`<div class="stats">
    ${st("Net revenue",naira(rev),`${S.length} sales, ${R.length} refund${R.length===1?"":"s"}`,"p")}
    ${st("Gross profit",naira(prof),rev>0?(prof/rev*100).toFixed(1)+"% margin":"","p")}
    ${st("Units sold",units.toLocaleString("en-NG"),(units/days).toFixed(1)+" per day")}
    ${st("Average sale",naira(S.length?money(svSum(S,x=>x.total)/S.length):0),"per transaction")}
    ${st("Refunds",naira(svSum(R,x=>x.amount)),"money returned to customers",R.length?"warn":"b")}
    ${st("Damages and losses",naira(lossVal),"at cost price",lossVal?"bad":"b")}
    ${st("Dead stock",dead.length+" products",naira(dead.reduce((s,r)=>s+r.p.stock*r.p.cost,0))+" tied up, no sales",dead.length?"warn":"b")}
    ${st("Expiry at risk",naira(bv(ex)+bv(sn)),`${ex.length} expired, ${sn.length} expiring soon`,ex.length?"bad":sn.length?"warn":"b")}
  </div>
  <div class="cols">
  ${pn("FAST-SELLING PRODUCTS",li(fast,r=>`<div class="li"><span>${esc(r.p.name)}<small>${r.u} ${esc(r.p.unit)} sold · ${r.rate.toFixed(1)}/day · ${r.p.stock} left</small></span><b>${naira(r.rev)}</b></div>`))}
  ${pn("RESTOCK SOON (14 days or less of stock)",li(reorder,r=>`<div class="li"><span>${esc(r.p.name)}<small>${r.rate.toFixed(1)} ${esc(r.p.unit)}/day · ${r.p.stock} left</small></span><span class="tag ${r.p.stock<=0?"t-bad":"t-warn"}">${r.p.stock<=0?"Out":dl(r)}</span></div>`))}
  ${pn("SLOW AND DEAD STOCK",li(slow,r=>`<div class="li"><span>${esc(r.p.name)}<small>${r.u>0?r.u+" sold":"No sales"} in ${days} days · ${r.p.stock} ${esc(r.p.unit)} in stock</small></span><b>${naira(r.p.stock*r.p.cost)}</b></div>`))}
  ${pn("HIGHEST PROFIT PRODUCTS",li(top,r=>`<div class="li"><span>${esc(r.p.name)}<small>${r.u} ${esc(r.p.unit)} sold · ${r.margin==null?"—":r.margin.toFixed(1)+"% margin"}</small></span><b class="pos">${naira(r.profit)}</b></div>`))}
  ${pn("LOWEST MARGIN PRODUCTS",li(low,r=>`<div class="li"><span>${esc(r.p.name)}<small>${r.u} ${esc(r.p.unit)} sold · profit ${naira(r.profit)}</small></span><span class="tag ${r.margin==null||r.margin<10?"t-bad":"t-warn"}">${r.margin==null?"—":r.margin.toFixed(1)+"%"}</span></div>`))}
  ${pn("DAMAGES AND OTHER REMOVALS",li(dmRows,([k,d])=>`<div class="li"><span>${esc(k)}<small>${r6(d.u)} units</small></span><b class="${LOSS.includes(k)||k==="Returned damaged"?"neg":""}">${naira(money(d.v))}</b></div>`)+(dpRows.length?`<p class="hint" style="margin-top:10px">Most damaged or lost products</p>`+li(dpRows,([id,d])=>`<div class="li"><span>${esc(prodOf(id)?.name||"Archived product")}<small>${r6(d.u)} units</small></span><b class="neg">${naira(money(d.v))}</b></div>`):""))}
  ${pn("EXPIRY WATCH",li([...ex,...sn].sort((a,b)=>daysTo(a)-daysTo(b)).slice(0,8),b=>`<div class="li"><span>${esc(prodOf(b.productId)?.name||"Archived")}<small>Batch ${esc(b.batchNo)} · ${b.qtyRemaining} left · ${naira(money(b.qtyRemaining*(b.unitCost||0)))} at cost</small></span><span class="tag ${daysTo(b)<0?"t-bad":"t-warn"}">${daysTo(b)<0?"Expired":daysTo(b)+" days"}</span></div>`))}
  ${pn("REVENUE BY WEEKDAY",chart([wd.map(v=>Math.round(v))]))}
  ${pn("PAYMENT METHODS",pays.map(([m,v])=>`<div class="pb"><div><span>${esc(m)}</span><span>${naira(v)}</span></div><div class="pbar"><i style="width:${v/pmax*100}%"></i></div></div>`).join(""))}
  ${pn("PERFORMANCE BY CATEGORY",Object.entries(cat).sort((a,b)=>b[1].rev-a[1].rev).map(([c,v])=>`<div class="li"><span>${esc(c)}<small>profit ${naira(money(v.profit))}</small></span><b>${naira(money(v.rev))}</b></div>`).join(""),true)}
  </div>`}