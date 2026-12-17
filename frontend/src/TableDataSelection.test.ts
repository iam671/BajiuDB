import {createApp,h,nextTick,reactive,type App} from 'vue'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import TableDataEditor from './TableDataEditor.vue'
import {defaults,type AdminRequest,type QueryResult} from './api'
import {deleteRowsSQL,readColumns} from './tableEditing'
import {sqlText} from './tableData'

type Confirmation={title:string;body:string;label:string;action:()=>void|Promise<void>}
let app:App|undefined,root:HTMLDivElement,confirm:ReturnType<typeof vi.fn<(request:Confirmation)=>void>>,admin:ReturnType<typeof vi.fn>,records:(string|null)[][],affected:string,failure:string,keyAvailable:boolean
let afterUpdate:()=>void,updateError:string
const result=(columns:string[],rows:(string|null)[][]):QueryResult=>({columns,rows,affected:'0',truncated:false})
const fields=result(['Field','Type','Null','Key','Default','Extra','Comment'],[['id','bigint unsigned','NO','PRI',null,'',''],['value','varchar(100)','YES','',null,'','']])
const state=reactive({sessionKey:'qa-session',refreshKey:0})
async function settle(){for(let i=0;i<20;i++){await nextTick();await Promise.resolve()}}
function button(text:string){return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent?.trim()===text)!}
const rows=()=>Array.from(root.querySelectorAll<HTMLElement>('.table-data-grid tbody tr[aria-selected]'))
const selected=()=>rows().filter(r=>r.getAttribute('aria-selected')==='true').map(r=>Number(r.getAttribute('aria-rowindex'))-2)
async function click(index:number,options:MouseEventInit={},cell=false){rows().find(row=>Number(row.getAttribute('aria-rowindex'))===index+2)!.querySelectorAll('td')[cell?2:0]!.dispatchEvent(new MouseEvent('click',{bubbles:true,...options}));await settle()}
beforeEach(()=>{
 root=document.createElement('div');document.body.append(root);localStorage.clear();confirm=vi.fn();affected='2';failure='';keyAvailable=true;state.sessionKey='qa-session';state.refreshKey=0;afterUpdate=()=>{};updateError=''
 records=Array.from({length:8},(_,i)=>[(18446744073709551600n+BigInt(i)).toString(),i===1?null:'value-'+i])
 vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 admin=vi.fn(async(_task:string,_id:string,_db:string,req:AdminRequest)=>{
  const sql=req.sql??''
  if(req.operation==='transaction-begin')return {completed:1,error:'',results:[],transactionId:'qa-transaction',transactionActive:true}
  if(sql.startsWith('SHOW FULL'))return {completed:4,error:'',results:[fields,result(['Non_unique','Key_name','Seq_in_index','Column_name','Index_type'],keyAvailable?[['0','PRIMARY','1','id','BTREE']]:[]),result([],[]),result([],[])],transactionActive:!!req.transactionId}
  if(sql.startsWith('DELETE')){if(!failure)records=records.slice(Number(affected));return {completed:failure?0:1,error:failure,results:[{...result([],[]),affected}],transactionActive:!!req.transactionId}}
  if(sql.startsWith('UPDATE')){if(!updateError)afterUpdate();return {completed:updateError?0:1,error:updateError,results:[{...result([],[]),affected:updateError?'0':'1'}],transactionActive:!!req.transactionId}}
  return {completed:1,error:'',results:[result(['id','value'],records.map(r=>[...r]))],transactionActive:!!req.transactionId}
 })
 window.go={main:{App:{DatabaseAdmin:admin,CancelDatabaseTask:vi.fn(async()=>{})} as never}}
})
afterEach(()=>{app?.unmount();root.remove();delete window.go;vi.unstubAllGlobals()})
async function mount(){app=createApp({render:()=>h(TableDataEditor,{...state,profile:{...defaults(),id:'qa'},database:'qa_db',table:'items',section:'data',active:true,connected:true,onConfirm:request=>confirm(request)})});app.mount(root);await settle()}
const deletes=()=>admin.mock.calls.filter(call=>call[3].sql?.startsWith('DELETE'))
const updates=()=>admin.mock.calls.filter(call=>call[3].sql?.startsWith('UPDATE'))
async function editFirstValue(value:string){
 rows()[0]!.querySelectorAll('td')[2]!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle()
 const input=root.querySelector<HTMLTextAreaElement>('.grid-cell-editor textarea')!
 input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));await settle()
}
it('selects/toggles individual rows and ranges through cells or row numbers, preserving right-click selection',async()=>{
 await mount();await click(0);await click(2,{ctrlKey:true},true);expect(selected()).toEqual([0,2]);await click(0,{ctrlKey:true});expect(selected()).toEqual([2]);await click(1);await click(4,{shiftKey:true},true);expect(selected()).toEqual([1,2,3,4]);await click(6,{ctrlKey:true});await click(7,{ctrlKey:true,shiftKey:true});expect(selected()).toEqual([1,2,3,4,6,7])
 rows()[2]!.querySelector('td[id]')!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();expect(selected()).toEqual([1,2,3,4,6,7]);expect(deletes()).toHaveLength(0)
 await click(2);expect(selected()).toEqual([2]);await click(2,{ctrlKey:true});expect(selected()).toEqual([]);expect(button('删除').disabled).toBe(true)
})
it('does not delete before confirmation; executes one bounded snapshot DELETE for the selected records',async()=>{
 await mount();await click(0);await click(1,{ctrlKey:true});button('删除').click();await settle();expect(confirm).toHaveBeenCalledOnce();expect(confirm.mock.calls[0]![0].title).toContain('2 条记录');expect(deletes()).toHaveLength(0)
 await confirm.mock.calls[0]![0].action();await settle();expect(deletes()).toHaveLength(1);const sql=deletes()[0]![3].sql!;expect(sql).toContain('DELETE FROM `qa_db`.`items` WHERE ');expect(sql).toContain(' OR ');expect(sql).toContain(sqlText('18446744073709551600'));expect(sql).toContain(sqlText('18446744073709551601'));expect(sql).not.toContain(sqlText('18446744073709551602'));expect(sql).toContain('CAST(NULL AS BINARY)');expect(sql).toMatch(/LIMIT 2;$/);expect(root.textContent).toContain('已删除 2 条记录');expect(selected()).toEqual([0])
})
it('saves on a row click and follows the intended selection by key when the page reorders',async()=>{
 await mount();await editFirstValue('edited');expect(updates()).toHaveLength(0)
 afterUpdate=()=>{records[0]![1]='edited';records.reverse()}
 await click(2,{ctrlKey:true},true);expect(confirm).not.toHaveBeenCalled();expect(updates()).toHaveLength(1)
 expect(updates()[0]![3].sql).toContain('SET `value`='+sqlText('edited'));expect(updates()[0]![3].sql).toMatch(/LIMIT 1;$/)
 expect(selected()).toEqual([5,7]);expect(rows()[5]!.querySelector('.cell-selected')?.textContent).toContain('value-2');expect(rows()[7]!.textContent).toContain('edited')
})
it('saves on a click outside the grid but performs no write for an unchanged value or Escape',async()=>{
 await mount();await editFirstValue('value-0');const calls=admin.mock.calls.length
 document.body.click();await new Promise(resolve=>setTimeout(resolve,0));await settle();expect(admin).toHaveBeenCalledTimes(calls)
 await editFirstValue('cancelled');document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await settle()
 document.body.click();await new Promise(resolve=>setTimeout(resolve,0));await settle();expect(updates()).toHaveLength(0)
 await editFirstValue('saved outside');afterUpdate=()=>{records[0]![1]='saved outside'};document.body.click()
 await vi.waitFor(()=>expect(rows()[0]?.textContent).toContain('saved outside'));expect(updates()).toHaveLength(1);expect(confirm).not.toHaveBeenCalled()
})
it('retains the original draft and does not move to another record or retry automatically after a save error',async()=>{
 await mount();await editFirstValue('invalid');updateError='duplicate entry';await click(2,{},true)
 expect(confirm).not.toHaveBeenCalled();expect(selected()).toEqual([0]);expect(root.querySelector('[role="alert"]')?.textContent).toContain('duplicate entry');expect(rows()[0]?.textContent).toContain('invalid')
 document.body.click();await new Promise(resolve=>setTimeout(resolve,0));await click(2,{},true);expect(updates()).toHaveLength(1)
})
it('automatically saves an edited value inside the current transaction and leaves it uncommitted',async()=>{
 await mount();button('开始事务').click();await settle();await editFirstValue('pending commit');await click(1)
 expect(updates()).toHaveLength(1);expect(updates()[0]![3].transactionId).toBe('qa-transaction');expect(root.textContent).toContain('尚未提交');expect(admin.mock.calls.some(call=>call[3].operation==='transaction-commit')).toBe(false)
})
it('sorts native column values descending first, then ascending, and clears back to the default without removing the filter',async()=>{
 await mount();button('筛选').click();await settle();const filter=root.querySelector<HTMLInputElement>('[aria-label="查询内容"]')!
 filter.value='value';filter.dispatchEvent(new Event('input',{bubbles:true}));await settle();button('查询').click();await settle()
 const heading=Array.from(root.querySelectorAll<HTMLButtonElement>('.table-sort-button')).find(node=>node.textContent==='value')!
 heading.click();await settle();expect(heading.closest('th')?.getAttribute('aria-sort')).toBe('descending');expect(admin.mock.calls.at(-1)![3].sql).toContain('ORDER BY `items`.`value` DESC,`items`.`id` ASC')
 heading.click();await settle();expect(heading.closest('th')?.getAttribute('aria-sort')).toBe('ascending');expect(admin.mock.calls.at(-1)![3].sql).toContain('ORDER BY `items`.`value` ASC,`items`.`id` ASC')
 root.querySelector<HTMLButtonElement>('[aria-label="清除排序"]')!.click();await settle();const sql=admin.mock.calls.at(-1)![3].sql
 expect(sql).toContain('WHERE');expect(sql).toContain(sqlText('value'));expect(sql).toContain('ORDER BY `items`.`id` ASC LIMIT');expect(root.querySelector('[aria-label="清除排序"]')).toBeNull();expect(heading.closest('th')?.hasAttribute('aria-sort')).toBe(false)
})
it('mixes AND and OR between filter rows, keeps applied conditions across pages, and supports removing and clearing rows',async()=>{
 await mount();button('筛选').click();await settle()
 expect(root.querySelector('.table-data-filter [aria-label="排序字段"], .table-data-filter [aria-label="排序方向"]')).toBeNull()
 async function enter(label:string,value:string){
  const input=root.querySelector<HTMLInputElement>('input[aria-label="'+label+'"]')!
  input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));await settle()
 }
 const sql=():string=>admin.mock.calls.at(-1)![3].sql
 const nameFilter='(`value`='+sqlText('value-2')+')'
 const idFilter='(`id`>'+sqlText('18446744073709551600')+')'
 const upperFilter='(`id`<'+sqlText('18446744073709551607')+')'
 expect(root.querySelector<HTMLInputElement>('[aria-label="查询条件"]')?.value).toBe('等于')
 await enter('筛选字段','value');await enter('查询内容','value-2')
 expect(root.querySelector('[aria-label="条件连接方式 1"]')).toBeNull()
 button('添加条件').click();await settle()
 expect(root.querySelector<HTMLInputElement>('[aria-label="查询条件 2"]')?.value).toBe('等于')
 const joinControl=root.querySelector('[aria-label="条件连接方式 1"]')!
 expect(root.querySelector('[aria-label="查询内容"]')!.compareDocumentPosition(joinControl)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
 expect(root.querySelector('[aria-label="条件连接方式 2"]')).toBeNull()
 await enter('筛选字段 2','id');await enter('查询条件 2','大于');await enter('查询内容 2','18446744073709551600')
 button('查询').click();await settle();expect(sql()).toContain('WHERE ('+nameFilter+' AND '+idFilter+')')
 await enter('条件连接方式 1','OR');button('添加条件').click();await settle()
 await enter('筛选字段 3','id');await enter('查询条件 3','小于');await enter('查询内容 3','18446744073709551607')
 expect(root.querySelector<HTMLInputElement>('input[aria-label="条件连接方式 2"]')?.value).toBe('AND')
 button('查询').click();await settle();expect(sql()).toContain('WHERE ('+nameFilter+' OR '+idFilter+' AND '+upperFilter+')')
 await enter('查询内容','rejected');admin.mockRejectedValueOnce(new Error('filter rejected'));button('查询').click();await settle()
 expect(root.querySelector('[role="alert"]')?.textContent).toContain('filter rejected')
 await enter('页码','2')
 button('跳转').click();await settle();expect(sql()).toContain('WHERE ('+nameFilter+' OR '+idFilter+' AND '+upperFilter+')');expect(sql()).toContain('OFFSET 1000;')
 root.querySelector<HTMLButtonElement>('[aria-label="删除条件 1"]')!.click();await settle()
 button('查询').click();await settle();expect(sql()).toContain('WHERE ('+idFilter+' AND '+upperFilter+')');expect(sql()).not.toContain(nameFilter);expect(sql()).toContain('OFFSET 0;')
 root.querySelector<HTMLButtonElement>('.table-sort-button')!.click();await settle()
 button('清空').click();await settle();expect(sql()).not.toContain(' WHERE ');expect(sql()).toContain('ORDER BY `items`.`id` DESC');expect(root.querySelectorAll('.table-filter-row')).toHaveLength(1)
 expect(root.querySelector<HTMLInputElement>('[aria-label="查询条件"]')?.value).toBe('等于')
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
