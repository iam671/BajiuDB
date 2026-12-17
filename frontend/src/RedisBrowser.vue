<script setup lang="ts">
import {computed, onUnmounted, ref, shallowRef, watch} from 'vue'
import {ChevronDown, ChevronRight, Folder, KeyRound, RefreshCw, Search, X} from '@lucide/vue'
import {api, errorText, type Profile, type RedisDetail, type RedisKey, type RedisRequest} from './api'

const props = defineProps<{profile:Profile; database:string; active:boolean; connected:boolean; sessionKey:string; refreshKey:number}>()
const emit = defineEmits<{
  dirty:[boolean]
  busy:[boolean]
  confirm:[{title:string; body:string; label:string; action:()=>void}]
}>()
const search = ref(''), appliedSearch = ref(''), cursor = ref('0')
const rows = shallowRef<RedisKey[]>([]), selected = ref<string>(), namespace = ref('')
const expanded = ref(new Set<string>())
const detail = shallowRef<RedisDetail>()
const name = ref(''), value = ref('')
const task = ref(''), operation = ref(''), error = ref(''), status = ref('')
const loaded = ref(false), loadedSession=ref('')
const sessionChanged = computed(()=>loaded.value && !!props.sessionKey && loadedSession.value!==props.sessionKey)
const nameDirty = computed(()=> !!detail.value && name.value !== detail.value.key.name)
const valueDirty = computed(()=> !!detail.value?.version && value.value !== detail.value.value)
const dirty = computed(()=>nameDirty.value || valueDirty.value)
watch(dirty, v=>emit('dirty',v), {flush:'sync'})
watch(operation, v=>emit('busy',v==='rename'||v==='save'), {flush:'sync'})

type Node = {id:string; label:string; depth:number; key?:RedisKey}
const sortedRows = computed(()=>[...rows.value].sort((a,b)=>a.name.localeCompare(b.name) || a.id.localeCompare(b.id)))
const tableRows = computed(()=>namespace.value
  ? sortedRows.value.filter(key=>key.encoding==='text' && key.name.startsWith(namespace.value))
  : sortedRows.value)
const treeNodes = computed(()=>{
  type Branch = {children:Map<string,Branch>; leaves:RedisKey[]}
  const root:Branch = {children:new Map(),leaves:[]}
  for (const key of sortedRows.value) {
    let branch = root
    if (key.encoding==='text') {
      for (const part of key.name.split(':',64).slice(0,-1)) {
        let next = branch.children.get(part)
        if (!next) { next={children:new Map(),leaves:[]}; branch.children.set(part,next) }
        branch = next
      }
    }
    branch.leaves.push(key)
  }
  const visible:Node[] = []
  function append(branch:Branch, prefix:string, depth:number) {
    for (const [part,child] of branch.children) {
      const id=prefix+part+':'
      visible.push({id,label:part||':',depth})
      if (expanded.value.has(id)) append(child,id,depth+1)
    }
    for (const key of branch.leaves) {
      const label=key.encoding==='hex' ? 'HEX '+key.name : key.name.slice(prefix.length)||(prefix?':':'（空键名）')
      visible.push({id:'key/'+key.id,label,depth,key})
    }
  }
  append(root,'',0)
  return visible
})

function keyLabel(key:RedisKey) {
  return key.encoding==='hex' ? 'HEX '+key.name : key.name || '（空键名）'
}
function sizeLabel(size:number|null) {
  if (size===null) return '—'
  if (size<1024) return size+' B'
  if (size<1024*1024) return (size/1024).toFixed(1)+' KiB'
  return (size/(1024*1024)).toFixed(1)+' MiB'
}
function ttlLabel(ttl:number|null) {
  if (ttl===null) return '—'
  if (ttl===-2) return '已过期'
  if (ttl===-1) return '永久'
  return ttl<1000 ? ttl+' ms' : (ttl/1000).toFixed(1)+' s'
}

function abandon(action:()=>void) {
  if (dirty.value) {
    emit('confirm',{title:'放弃 Redis 修改？',body:'当前键名或值有未保存的修改。',label:'放弃修改',action})
  } else {
    action()
  }
}
function resetDetail() {
  selected.value=undefined
  detail.value=undefined
  name.value=''
  value.value=''
}
function useDetail(next:RedisDetail) {
  name.value=next.key.name
  value.value=next.value
  detail.value=next
  selected.value=next.key.id
}
function expandKey(key:RedisKey) {
  namespace.value=''
  if (key.encoding!=='text') return
  let prefix=''
  for (const part of key.name.split(':',64).slice(0,-1)) {
    prefix+=part+':'
    expanded.value.add(prefix)
  }
}
function toggleBranch(id:string) {
  if (expanded.value.has(id)) {
    expanded.value.delete(id)
    namespace.value=namespace.value===id?'':id
  } else {
    expanded.value.add(id)
    namespace.value=id
  }
}
function cancel() {
  const id=task.value
  task.value=''
  operation.value=''
  if (id) void api.CancelDatabaseTask(id).catch(()=>{})
}
async function run(kind:string, work:(call:(request:RedisRequest,kind?:string)=>Promise<Awaited<ReturnType<typeof api.DatabaseAdmin>>['redis']>)=>Promise<void>) {
  if (!props.connected || operation.value==='rename' || operation.value==='save') return
  cancel()
  const id=crypto.randomUUID()
  task.value=id
  operation.value=kind
  error.value=''
  status.value=''
  try {
    await work(async (request,purpose=kind)=>{
      const result=await api.DatabaseAdmin(id,props.profile.id,props.database,{operation:'redis-'+purpose,redis:request})
      if (task.value!==id) return
      if (result.error || !result.redis) throw new Error(result.error || '服务器未返回 Redis 结果')
      return result.redis
    })
  } catch (e) {
    if (task.value===id) error.value=errorText(e)
  } finally {
    if (task.value===id) {task.value='';operation.value=''}
  }
}
function scan(reset:boolean) {
  if (operation.value) return
  const scanPage=()=>void run('list',async call=>{
    const filter=reset?search.value:appliedSearch.value
    const response=await call({search:filter,cursor:reset?'0':cursor.value})
    if (!response) return
    const batch=response.keys??[]
    if (reset) {
      appliedSearch.value=filter
      namespace.value=''
      resetDetail()
      rows.value=batch
    } else {
      const known=new Map(rows.value.map(row=>[row.id,row]))
      for (const row of batch) known.set(row.id,row)
      rows.value=[...known.values()]
    }
    cursor.value=response.cursor??'0'
    loadedSession.value=props.sessionKey
    loaded.value=true
  })
  if (reset) abandon(scanPage)
  else scanPage()
}
function selectKey(key:RedisKey) {
  if (!props.connected || sessionChanged.value || detail.value?.key.id===key.id || operation.value==='list' || operation.value==='rename' || operation.value==='save') return
  abandon(()=>{
    resetDetail()
    selected.value=key.id
    if (!tableRows.value.some(row=>row.id===key.id)) expandKey(key)
    else if (key.encoding==='text') {
      const current=namespace.value
      expandKey(key)
      namespace.value=current
    }
    void run('read',async call=>{
      const result=await call({key:key.id})
      if (result?.detail) useDetail(result.detail)
    })
  })
}
function updateRow(key:RedisKey, oldID=key.id, preview?:string) {
  rows.value=rows.value.filter(row=>row.id!==key.id||row.id===oldID)
    .map(row=>row.id===oldID ? {...key,preview:preview??row.preview} : row)
}
function saveName() {
  const current=detail.value
  if (!current || !nameDirty.value || valueDirty.value || sessionChanged.value) return
  const draft=name.value
  void run('rename',async call=>{
    const result=await call({key:current.key.id,name:draft,encoding:current.key.encoding})
    if (!result?.renamed) return
    const renamed={...current.key,...result.renamed,type:current.key.type,ttl:current.key.ttl,size:current.key.size}
    updateRow(renamed,current.key.id)
    useDetail({...current,key:renamed})
    expandKey(renamed)
    status.value='键名已保存。'
  })
}
function previewValue(next:RedisDetail) {
  if (next.encoding==='json') {
    try { return (JSON.parse(next.value) as unknown[]).length+' 项' } catch { return '' }
  }
  const preview=next.value.slice(0,96)
  return (next.encoding==='hex'?'HEX ':'')+preview+(next.value.length>96?'…':'')
}
function saveValue() {
  const current=detail.value
  if (!current?.version || !valueDirty.value || sessionChanged.value) return
  const draft=value.value
  void run('save',async call=>{
    const response=await call({key:current.key.id,encoding:current.encoding,value:draft,version:current.version})
    if (!response?.saved) return
    // Mark the write as completed before readback so a refresh failure cannot resend it.
    const saved={...current,value:draft,version:''}
    detail.value=saved
    updateRow(saved.key,saved.key.id,previewValue(saved))
    status.value='值已保存。'
    const result=await call({key:current.key.id},'read')
    if (result?.detail) {
      detail.value=result.detail
      value.value=result.detail.value
      updateRow(result.detail.key,result.detail.key.id,previewValue(result.detail))
    }
  })
}

watch(()=>props.sessionKey,(session,old)=>{
  if (session===old) return
  cancel()
  if (!session || dirty.value) return
  rows.value=[]
  cursor.value='0'
  namespace.value=''
  loaded.value=false
  resetDetail()
})
watch([()=>props.active,()=>props.connected,()=>props.sessionKey],()=>{
  if (props.active && props.connected && !loaded.value && !operation.value) scan(true)
},{immediate:true})
watch(()=>props.refreshKey,()=>scan(true))
onUnmounted(cancel)
</script>

<template>
  <section class="redis-browser">
    <form class="redis-toolbar" @submit.prevent="scan(true)">
      <label class="redis-search">
        <Search :size="15"/>
        <input v-model="search" type="search" aria-label="按键名筛选" placeholder="按键名筛选" :disabled="!connected"/>
      </label>
      <button class="native-button" :disabled="!connected||!!operation">查找</button>
      <button type="button" class="native-button" :disabled="!connected||!!operation" @click="scan(true)"><RefreshCw :size="14"/>刷新</button>
      <span>{{profile.name}} / DB {{database}}</span>
    </form>
    <div v-if="error||status||!connected||sessionChanged" class="redis-notice" :class="{error:error||!connected||sessionChanged}" :role="error?'alert':'status'">
      {{!connected?'连接已关闭。':error|| (sessionChanged?'连接已重新打开，请刷新键列表。':status)}}
      <button v-if="connected&&(error||status)" class="icon-button" aria-label="关闭提示" @click="error='';status=''"><X :size="14"/></button>
    </div>
    <div class="redis-layout">
      <nav class="redis-tree" aria-label="Redis 键树">
        <button class="redis-branch" :class="{selected:!namespace}" @click="namespace=''"><Folder :size="15"/>所有键</button>
        <button v-for="node in treeNodes" :key="node.key?'leaf/'+node.id:'branch/'+node.id" class="redis-branch"
          :class="{selected:node.key?selected===node.key.id:namespace===node.id}" :style="{paddingLeft:8+Math.min(node.depth,12)*12+'px'}"
          :aria-expanded="node.key?undefined:expanded.has(node.id)" :title="node.key?keyLabel(node.key):node.id"
          @click="node.key?selectKey(node.key):toggleBranch(node.id)">
          <KeyRound v-if="node.key" :size="13"/>
          <ChevronDown v-else-if="expanded.has(node.id)" :size="13"/>
          <ChevronRight v-else :size="13"/>
          <span>{{node.label}}</span>
        </button>
      </nav>
      <div class="redis-content">
        <div class="redis-grid">
          <table aria-label="Redis 键列表">
            <thead><tr><th>键</th><th>类型</th><th>值</th><th title="Redis 报告的内存占用">大小</th><th title="读取时的剩余生存时间">TTL</th></tr></thead>
            <tbody>
              <tr v-for="row in tableRows" :key="row.id" :class="{selected:selected===row.id}" @click="selectKey(row)">
                <td :title="keyLabel(row)"><button @click.stop="selectKey(row)">{{keyLabel(row)}}</button></td>
                <td>{{row.type}}</td><td :title="row.preview">{{row.preview}}</td><td>{{sizeLabel(row.size)}}</td><td>{{ttlLabel(row.ttl)}}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!tableRows.length&&!operation" class="redis-empty">{{appliedSearch?'本批未找到匹配键':'暂无键'}}</p>
        </div>
        <div class="redis-footer">
          <span>{{operation==='list'?'正在扫描键…':operation==='read'?'正在读取键…':tableRows.length+' 个键'}}</span>
          <button v-if="!sessionChanged&&cursor!=='0'" class="native-button" :disabled="!connected||!!operation" @click="scan(false)">加载更多</button>
        </div>
        <div v-if="detail" class="redis-editor">
          <div class="redis-edit-row">
            <label :for="'redis-edit-key-'+profile.id+'-'+database">键名 <small v-if="detail.key.encoding==='hex'">HEX</small></label>
            <input :id="'redis-edit-key-'+profile.id+'-'+database" v-model="name" aria-label="键名" spellcheck="false" :disabled="!connected||!!operation"/>
            <button class="native-button" :disabled="!connected||sessionChanged||!nameDirty||valueDirty||!!operation" @click="saveName">保存键名</button>
          </div>
          <div class="redis-edit-row redis-value-row">
            <label :for="'redis-edit-value-'+profile.id+'-'+database">值 <small v-if="detail.encoding!=='text'">{{detail.encoding.toUpperCase()}}</small></label>
            <textarea :id="'redis-edit-value-'+profile.id+'-'+database" v-model="value" aria-label="值" spellcheck="false" :readonly="!detail.version||!connected||!!operation"/>
            <button class="native-button" :disabled="!connected||sessionChanged||!valueDirty||!!operation" @click="saveValue">保存值</button>
          </div>
          <p v-if="detail.note" class="redis-editor-note">{{detail.note}}</p>
          <button v-if="dirty" class="redis-revert" :disabled="!!operation" @click="useDetail(detail)">撤销未保存修改</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.redis-browser{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:#fff}
.redis-toolbar,.redis-footer{display:flex;align-items:center;gap:8px;padding:7px 12px;background:#f4f7f9;border-bottom:1px solid #d9e1e8}
.redis-toolbar>span{margin-left:auto;color:#53697b;white-space:nowrap}
.redis-search{display:flex;align-items:center;gap:6px;border:1px solid #a8bbcb;background:#fff;padding:0 7px;max-width:45%;color:#50697d}
.redis-search:focus-within{border-color:#0087d9}
.redis-search input{min-width:0;width:230px;height:27px;border:0;background:transparent;outline:0}
.native-button{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:27px;padding:3px 9px;border:1px solid #afbbc4;background:#f2f4f6;white-space:nowrap}
.native-button:not(:disabled):hover{background:#e0f0fb;border-color:#7bb8e3}
.redis-layout{display:flex;flex:1;overflow:hidden}
.redis-tree{width:clamp(132px,22%,230px);flex:none;overflow:auto;background:#fafcfd;border-right:1px solid #d9e1e8;padding:4px 0}
.redis-branch{display:flex;align-items:center;gap:6px;width:100%;height:27px;padding:0 8px;background:transparent;border:0;text-align:left}
.redis-branch svg{flex-shrink:0;color:#47799b}
.redis-branch span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.redis-branch:hover,.redis-grid tr:hover{background:#edf5fb}
.redis-branch.selected,.redis-grid tr.selected{background:#c9e5fa}
.redis-content{min-width:0;display:flex;flex:1;flex-direction:column;overflow:hidden}
.redis-grid{flex:1;min-height:60px;overflow:auto}
.redis-grid table{width:100%;min-width:460px;table-layout:fixed;border-collapse:separate;border-spacing:0}
.redis-grid th,.redis-grid td{padding:5px 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-bottom:1px solid #dce4eb;border-right:1px solid #dce4eb;text-align:left}
.redis-grid th{position:sticky;top:0;background:#eef3f7;color:#324d62;font-weight:600}
.redis-grid th:first-child{width:30%}
.redis-grid th:nth-child(2){width:80px}
.redis-grid th:nth-child(4),.redis-grid th:nth-child(5){width:92px}
.redis-grid td:first-child button{display:block;background:none;border:0;padding:0;width:100%;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.redis-footer{justify-content:space-between;border-top:1px solid #d9e1e8;border-bottom:0;min-height:34px;color:#53697b}
.redis-empty,.redis-editor-note{color:#53697b;margin:8px 12px}
.redis-editor{padding:10px 12px;overflow:auto;max-height:50%;border-top:1px solid #d9e1e8;background:#fafcfd}
.redis-edit-row{display:grid;grid-template-columns:76px minmax(60px,1fr) max-content;align-items:start;gap:8px;margin-bottom:6px}
.redis-edit-row label{padding-top:5px}
.redis-edit-row small{color:#53697b}
.redis-edit-row input,.redis-edit-row textarea{min-width:0;background:white;border:1px solid #a8bbcb;padding:5px 7px;outline-offset:-1px}
.redis-edit-row textarea{min-height:60px;height:108px;max-height:280px;resize:vertical;font-family:Consolas,monospace;white-space:pre}
.redis-editor-note{margin-left:84px}
.redis-revert{border:0;background:transparent;color:#12639e;padding:3px 0;margin-left:84px}
.redis-notice{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 10px;color:#126742;background:#eef8f2}
.redis-notice.error{background:#fff1ee;color:#972b25}
.redis-notice button{border:0;background:transparent;color:inherit}
</style>
