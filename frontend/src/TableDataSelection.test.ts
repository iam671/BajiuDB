import {createApp,h,nextTick,reactive,type App} from 'vue'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import TableDataEditor from './TableDataEditor.vue'
import {defaults,type AdminRequest,type QueryResult} from './api'
import {deleteRowsSQL,readColumns} from './tableEditing'
import {sqlText} from './tableData'

type Confirmation={title:string;body:string;label:string;action:()=>void|Promise<void>}
let app:App|undefined,root:HTMLDivElement,confirm:ReturnType<typeof vi.fn<(request:Confirmation)=>void>>,admin:ReturnType<typeof vi.fn>,records:(string|null)[][],affected:string,failure:string,keyAvailable:boolean
const result=(columns:string[],rows:(string|null)[][]):QueryResult=>({columns,rows,affected:'0',truncated:false})
const fields=result(['Field','Type','Null','Key','Default','Extra','Comment'],[['id','bigint unsigned','NO','PRI',null,'',''],['value','varchar(100)','YES','',null,'','']])
const state=reactive({sessionKey:'qa-session',refreshKey:0})
async function settle(){for(let i=0;i<20;i++){await nextTick();await Promise.resolve()}}
function button(text:string){return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent?.trim()===text)!}
const rows=()=>Array.from(root.querySelectorAll<HTMLElement>('.table-data-grid tbody tr[aria-selected]'))
const selected=()=>rows().filter(r=>r.getAttribute('aria-selected')==='true').map(r=>Number(r.getAttribute('aria-rowindex'))-2)
async function click(index:number,options:MouseEventInit={},cell=false){rows().find(row=>Number(row.getAttribute('aria-rowindex'))===index+2)!.querySelectorAll('td')[cell?2:0]!.dispatchEvent(new MouseEvent('click',{bubbles:true,...options}));await settle()}
beforeEach(()=>{
 root=document.createElement('div');document.body.append(root);localStorage.clear();confirm=vi.fn();affected='2';failure='';keyAvailable=true;state.sessionKey='qa-session';state.refreshKey=0
 records=Array.from({length:8},(_,i)=>[(18446744073709551600n+BigInt(i)).toString(),i===1?null:'value-'+i])
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 admin=vi.fn(async(_task:string,_id:string,_db:string,req:AdminRequest)=>{
  const sql=req.sql??''
  if(req.operation==='transaction-begin')return {completed:1,error:'',results:[],transactionId:'qa-transaction',transactionActive:true}
  if(sql.startsWith('SHOW FULL'))return {completed:4,error:'',results:[fields,result(['Non_unique','Key_name','Seq_in_index','Column_name','Index_type'],keyAvailable?[['0','PRIMARY','1','id','BTREE']]:[]),result([],[]),result([],[])],transactionActive:!!req.transactionId}
  if(sql.startsWith('DELETE')){if(!failure)records=records.slice(Number(affected));return {completed:failure?0:1,error:failure,results:[{...result([],[]),affected}],transactionActive:!!req.transactionId}}
  return {completed:1,error:'',results:[result(['id','value'],records.map(r=>[...r]))],transactionActive:!!req.transactionId}
 })
 window.go={main:{App:{DatabaseAdmin:admin,CancelDatabaseTask:vi.fn(async()=>{})} as never}}
})
afterEach(()=>{app?.unmount();root.remove();delete window.go;vi.unstubAllGlobals()})
async function mount(){app=createApp({render:()=>h(TableDataEditor,{...state,profile:{...defaults(),id:'qa'},database:'qa_db',table:'items',section:'data',active:true,connected:true,onConfirm:request=>confirm(request)})});app.mount(root);await settle()}
const deletes=()=>admin.mock.calls.filter(call=>call[3].sql?.startsWith('DELETE'))
it('selects/toggles individual rows and ranges through cells or row numbers, preserving right-click selection',async()=>{
 await mount();await click(0);await click(2,{ctrlKey:true},true);expect(selected()).toEqual([0,2]);await click(0,{ctrlKey:true});expect(selected()).toEqual([2]);await click(1);await click(4,{shiftKey:true},true);expect(selected()).toEqual([1,2,3,4]);await click(6,{ctrlKey:true});await click(7,{ctrlKey:true,shiftKey:true});expect(selected()).toEqual([1,2,3,4,6,7])
 rows()[2]!.querySelector('td[id]')!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();expect(selected()).toEqual([1,2,3,4,6,7]);expect(deletes()).toHaveLength(0)
 await click(2);expect(selected()).toEqual([2]);await click(2,{ctrlKey:true});expect(selected()).toEqual([]);expect(button('删除').disabled).toBe(true)
})
it('does not delete before confirmation; executes one bounded snapshot DELETE for the selected records',async()=>{
 await mount();await click(0);await click(1,{ctrlKey:true});button('删除').click();await settle();expect(confirm).toHaveBeenCalledOnce();expect(confirm.mock.calls[0]![0].title).toContain('2 条记录');expect(deletes()).toHaveLength(0)
 await confirm.mock.calls[0]![0].action();await settle();expect(deletes()).toHaveLength(1);const sql=deletes()[0]![3].sql!;expect(sql).toContain('DELETE FROM `qa_db`.`items` WHERE ');expect(sql).toContain(' OR ');expect(sql).toContain(sqlText('18446744073709551600'));expect(sql).toContain(sqlText('18446744073709551601'));expect(sql).not.toContain(sqlText('18446744073709551602'));expect(sql).toContain('CAST(NULL AS BINARY)');expect(sql).toMatch(/LIMIT 2;$/);expect(root.textContent).toContain('已删除 2 条记录');expect(selected()).toEqual([0])
})
it('protects an unsaved cell when a modified selection would change the active row',async()=>{
 await mount();rows()[0]!.querySelectorAll('td')[2]!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle();const input=root.querySelector<HTMLTextAreaElement>('.grid-cell-editor textarea')!;input.value='unsaved';input.dispatchEvent(new Event('input',{bubbles:true}));await settle()
 await click(2,{ctrlKey:true});expect(confirm.mock.calls[0]![0].title).toContain('放弃');expect(selected()).toEqual([0]);expect(root.textContent).toContain('未保存');expect(deletes()).toHaveLength(0);await confirm.mock.calls[0]![0].action();await settle();expect(selected()).toEqual([0,2])
})
it('rejects a stale confirmation after a session change or page refresh',async()=>{
 await mount();await click(1,{ctrlKey:true});button('删除').click();await settle();const old=confirm.mock.calls.at(-1)![0];state.sessionKey='replacement-session';await settle();await old.action();await settle();expect(deletes()).toHaveLength(0)
})
it.each(['conflict','server','network'])('refreshes and drops the old selection after %s failure',async(mode)=>{
 await mount();await click(0);await click(2,{ctrlKey:true});button('删除').click();await settle();if(mode==='conflict')affected='1';else if(mode==='server')failure='foreign key rejected';else admin.mockRejectedValueOnce(new Error('connection lost'))
 await confirm.mock.calls.at(-1)![0].action();await settle();expect(root.querySelector('[role="alert"]')?.textContent).toContain('核对');expect(selected()).toEqual([0]);expect(deletes()).toHaveLength(1);expect(admin.mock.calls.at(-1)![3].sql).toMatch(/^SELECT/)
})
it('keeps batch deletes in the existing dedicated transaction and requires commit',async()=>{
 await mount();button('开始事务').click();await settle();await click(0);await click(1,{ctrlKey:true});button('删除').click();await settle();expect(confirm.mock.calls.at(-1)![0].body).toContain('提交事务');await confirm.mock.calls.at(-1)![0].action();await settle();expect(deletes()[0]![3].transactionId).toBe('qa-transaction');expect(root.textContent).toContain('尚未提交');expect(button('提交事务').disabled).toBe(false)
})
it('uses raw virtual row indexes for range selection and never selects spacer rows',async()=>{
 records=Array.from({length:200},(_,i)=>[String(i),'value-'+i]);await mount();await click(0)
 const viewport=root.querySelector<HTMLElement>('.table-data-grid')!;Object.defineProperty(viewport,'clientHeight',{value:360});viewport.scrollTop=36*100;viewport.dispatchEvent(new Event('scroll'));await new Promise(resolve=>requestAnimationFrame(resolve));await settle();expect(rows().length).toBeLessThan(50);await click(105,{shiftKey:true});button('删除').click();await settle();expect(confirm.mock.calls.at(-1)![0].title).toContain('106 条记录');expect(deletes()).toHaveLength(0)
})
it('clears old selections on reload and disables existing-row deletion without a usable unique key',async()=>{
 await mount();await click(3,{shiftKey:true});expect(selected()).toHaveLength(4);state.refreshKey++;await settle();expect(selected()).toEqual([0]);keyAvailable=false;state.refreshKey++;await settle();await click(3,{shiftKey:true});expect(button('删除').disabled).toBe(true)
})
it('rejects empty, duplicate and incomplete snapshots rather than producing unsafe DELETE SQL',()=>{
 const columns=readColumns(fields);expect(()=>deleteRowsSQL('qa','items',columns,[],records.slice(0,2))).toThrow('唯一键');expect(()=>deleteRowsSQL('qa','items',columns,['id'],[])).toThrow();expect(()=>deleteRowsSQL('qa','items',columns,['id'],[records[0]!,records[0]!])).toThrow('重复');expect(()=>deleteRowsSQL('qa','items',columns,['id'],[['1']])).toThrow('不完整')
 expect(deleteRowsSQL('odd`db','odd`table',columns,['id'],records.slice(0,2))).toContain('`odd``db`.`odd``table`')
})
