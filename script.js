// ===== Utilities =====
function $(sel){return document.querySelector(sel)}
function $all(sel){return Array.from(document.querySelectorAll(sel))}
function parseCSV(text){
  const lines = text.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n').filter(l=>l.trim().length>0)
  const header = lines[0].split(',').map(s=>s.trim())
  return lines.slice(1).map(line=>{
    const cols = []; let cur = ''; let inQ=false
    for(let i=0;i<line.length;i++){
      const c=line[i]
      if(c==='"'){ inQ = !inQ; continue }
      if(c===',' && !inQ){ cols.push(cur); cur=''; continue }
      cur+=c
    }
    cols.push(cur)
    const obj={}
    header.forEach((h,idx)=>obj[h]= (cols[idx]??'').trim())
    return obj
  })
}
function toCSV(rows){
  if(!rows || rows.length===0) return ''
  const header = Object.keys(rows[0])
  const esc = v => {
    const s = v==null ? '' : String(v)
    return /[",\n]/.test(s) ? '"'+s.replace(/"/g,'""')+'"' : s
  }
  const lines = [header.join(',')]
  rows.forEach(r=> lines.push(header.map(h=>esc(r[h])).join(',')))
  return lines.join('\n')
}
function download(name, text){
  const blob = new Blob([text], {type:'text/csv;charset=utf-8;'})
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  setTimeout(()=> URL.revokeObjectURL(url), 1000)
}
function toDate(s){const [y,m,d]=s.split('-').map(Number); return new Date(y,m-1,d)}
function fmtDate(d){const y=d.getFullYear(), m=String(d.getMonth()+1).padStart(2,'0'), da=String(d.getDate()).padStart(2,'0'); return `${y}-${m}-${da}`}
function timeStrToMin(t){const [H,M]=t.split(':').map(Number); return H*60+M}
function minToTimeStr(min){const H=Math.floor(min/60), M=min%60; return `${String(H).padStart(2,'0')}:${String(M).padStart(2,'0')}`}

// ===== State (LocalStorage-backed) =====
const state = {
  stores: [], employees: [], availability: [], skills: [], rules: [],
  generated: [] // GeneratedShift rows
}
const LS_KEY = 'shiftbuilder_state_v1'
function loadLS(){ try{ const j=localStorage.getItem(LS_KEY); if(j){ const o=JSON.parse(j); Object.assign(state,o)} }catch(e){console.warn(e)} }
function saveLS(){ localStorage.setItem(LS_KEY, JSON.stringify(state)) }

// ===== Tabs =====
$all('.tab-btn').forEach(btn=>{
  btn.addEventListener('click', e=>{
    $all('.tab-btn').forEach(b=>b.classList.remove('active'))
    $all('.tab').forEach(s=>s.classList.remove('active'))
    btn.classList.add('active')
    $('#'+btn.dataset.tab).classList.add('active')
  })
})

// ===== Data handlers =====
function previewData(){
  const obj = {
    stores: state.stores.slice(0,5),
    employees: state.employees.slice(0,5),
    availability: state.availability.slice(0,5),
    skills: state.skills.slice(0,5),
    rules: state.rules.slice(0,5)
  }
  $('#dataPreview').innerHTML = `<div class="card"><pre>${JSON.stringify(obj,null,2)}</pre></div>`
  refreshStoreOptions()
}
function refreshStoreOptions(){
  const sel = $('#storeSelect'); sel.innerHTML=''
  state.stores.forEach(s=>{
    const opt = document.createElement('option')
    opt.value = s.store_id; opt.textContent = `${s.store_id} ${s.store_name}`
    sel.appendChild(opt)
  })
}

// ===== File inputs =====
async function handleFile(input, key){
  const file = input.files[0]; if(!file) return
  const text = await file.text()
  const rows = parseCSV(text)
  state[key] = rows
  saveLS(); previewData()
}

$('#storesFile').addEventListener('change', e=> handleFile(e.target,'stores'))
$('#employeesFile').addEventListener('change', e=> handleFile(e.target,'employees'))
$('#availabilityFile').addEventListener('change', e=> handleFile(e.target,'availability'))
$('#skillsFile').addEventListener('change', e=> handleFile(e.target,'skills'))
$('#rulesFile').addEventListener('change', e=> handleFile(e.target,'rules'))

$('#clearAll').addEventListener('click', ()=>{
  if(confirm('LocalStorageのアプリデータを全削除しますか？')){
    localStorage.removeItem(LS_KEY)
    location.reload()
  }
})

// ===== Samples loader =====
async function loadSample(name){
  const res = await fetch('samples/'+name)
  return await res.text()
}
$('#loadSamples').addEventListener('click', async ()=>{
  const files = ['stores.csv','employees.csv','availability.csv','skills.csv','rules.csv']
  for(const fn of files){
    const text = await loadSample(fn)
    state[fn.replace('.csv','')] = parseCSV(text)
  }
  saveLS(); previewData()
})

// ===== Generate Shifts (Greedy with scoring) =====
function arrayToMapBy(arr, key){ const m=new Map(); arr.forEach(it=>m.set(it[key], it)); return m }
function getRule(key, def){ const r = state.rules.find(r=> String(r.key).trim()===key ); return r ? r.value : def }

function generateShifts(){
  const opts = Array.from($('#storeSelect').selectedOptions).map(o=>o.value)
  if(opts.length===0){ alert('店舗を選択してください'); return }
  const start = toDate($('#startDate').value)
  const end = toDate($('#endDate').value)
  if(!(start && end) || start>end){ alert('期間が不正です'); return }

  const splitTime = $('#splitTime').value || '13:00'
  const splitMin = timeStrToMin(splitTime)

  const storeById = arrayToMapBy(state.stores, 'store_id')
  const empById = arrayToMapBy(state.employees, 'employee_id')

  // index availability by date+employee
  const avByEmpDate = new Map()
  state.availability.forEach(a=>{
    const k = a.employee_id+'#'+a.date
    if(!avByEmpDate.has(k)) avByEmpDate.set(k, [])
    avByEmpDate.get(k).push(a)
  })

  // per-employee weekly counters (simple)
  const weeklyMinutes = new Map() // key: employee_id#YYYY-WW
  const consecDays = new Map()    // key: employee_id#YYYY-WW -> current streak

  const results = []
  const log = []

  // date loop
  for(let d=new Date(start); d<=end; d.setDate(d.getDate()+1)){
    const dateStr = fmtDate(d)
    const weekday = d.getDay() // 0-6
    const year = d.getFullYear()
    const oneJan = new Date(d.getFullYear(),0,1)
    const week = Math.ceil((((d - oneJan) / 86400000) + oneJan.getDay()+1)/7) // simple ISO-ish

    for(const storeId of opts){
      const store = storeById.get(storeId); if(!store) continue
      const openMin = timeStrToMin(store.open_time || '09:00')
      const closeMin = timeStrToMin(store.close_time || '19:00')

      const slots = [
        {slot:'AM', startMin: openMin, endMin: Math.min(splitMin, closeMin)},
        {slot:'PM', startMin: Math.max(splitMin, openMin), endMin: closeMin},
      ].filter(s=> s.startMin < s.endMin)

      const needTotal = Number(store.min_staff_total||0)
      const needPh = Number(store.min_pharmacists||0)
      const needCl = Number(store.min_clerks||0)

      for(const S of slots){
        let remainTotal = needTotal
        let remainPh = needPh
        let remainCl = needCl

        // candidate employees: active, role match, availability permits, not double-booked
        const candidates = state.employees.filter(emp=>{
          if(String(emp.active).toLowerCase()==='false') return false
          // availability
          const key = emp.employee_id+'#'+dateStr
          const av = avByEmpDate.get(key) || []
          // If there is any 'unavailable', reject. If any 'off' and slot matches, reject.
          let ok = true
          for(const a of av){
            const st = (a.status||'').toLowerCase()
            const period = (a.period||'ALL').toUpperCase()
            if(st==='unavailable'){ ok=false; break }
            if(st==='off' && (period==='ALL' || period===S.slot)){ ok=false; break }
          }
          return ok
        })

        // scoring
        const scored = candidates.map(emp=>{
          // weekly caps
          const weekKey = emp.employee_id+'#'+year+'-'+week
          const curMin = weeklyMinutes.get(weekKey)||0
          const capHours = Number(emp.weekly_hours_cap||40)
          const capMin = capHours*60
          let penaltyCap = 0
          if(curMin >= capMin) penaltyCap = 50
          else penaltyCap = (curMin/capMin)*10

          // consecutive days (very rough: if already assigned yesterday, +1)
          const consecKey = weekKey
          const consec = consecDays.get(consecKey)||0
          const maxConsec = Number(emp.max_consecutive_days||5)
          const penaltyConsec = consec>=maxConsec ? 50 : (consec/maxConsec)*10

          // home store preference
          const homeBonus = (emp.store_home===storeId)? 10 : 0
          const travelPenalty = (emp.store_home===storeId)? 0 : 10

          // skill bonus (TODO: tie to requirement type if needed)
          let skillBonus = 0
          // example: pharmacist gets bonus if store needs pharmacists, clerk otherwise
          if((emp.role||'').toLowerCase()==='pharmacist' && remainPh>0) skillBonus += 12
          if((emp.role||'').toLowerCase()==='clerk' && remainCl>0) skillBonus += 8

          // near evening cost penalty if PM goes beyond 17:00
          const eveningMin = 17*60
          const after5Penalty = (S.endMin>eveningMin && S.slot==='PM') ? 3 : 0

          const base = 30 // base desirability
          const score = base + homeBonus + skillBonus - travelPenalty - penaltyCap - penaltyConsec - after5Penalty
          return {emp, score}
        }).sort((a,b)=> b.score - a.score)

        const slotLen = S.endMin - S.startMin
        const picked = []
        // greedily pick
        for(const s of scored){
          if(remainTotal<=0) break
          const role = (s.emp.role||'').toLowerCase()
          if(role==='pharmacist' && remainPh<=0 && (remainCl>0)){ /* allow but prefer clerks */ }
          if(role==='clerk' && remainCl<=0 && (remainPh>0)){ /* allow but prefer pharmacists */ }

          // assign
          picked.push(s.emp)
          if(role==='pharmacist' && remainPh>0) remainPh--
          if(role==='clerk' && remainCl>0) remainCl--
          remainTotal--

          // update weekly counters
          const weekKey = s.emp.employee_id+'#'+year+'-'+week
          weeklyMinutes.set(weekKey, (weeklyMinutes.get(weekKey)||0)+slotLen)
          // naive consecutive: if already had previous day, else reset (approximation)
          // For MVP we increment; realistic tracking would need per-day history
          consecDays.set(weekKey, Math.min((consecDays.get(weekKey)||0)+1, Number(s.emp.max_consecutive_days||5)))
        }

        // write results
        picked.forEach(p=>{
          state.generated.push({
            date: dateStr,
            store_id: storeId,
            slot: S.slot,
            employee_id: p.employee_id,
            role: (p.role||'').toLowerCase()
          })
        })

        const warn = []
        if(remainPh>0) warn.push(`薬剤師不足:${remainPh}`)
        if(remainCl>0) warn.push(`事務不足:${remainCl}`)
        if(remainTotal>0) warn.push(`総人数不足:${remainTotal}`)
        if(warn.length>0){
          log.push(`[${dateStr} ${store.name} ${S.slot}] 未充足 → ${warn.join(', ')}`)
        } else {
          log.push(`[${dateStr} ${store.name} ${S.slot}] 充足 OK`)
        }
      }
    }
  }

  saveLS()
  $('#generateLog').innerHTML = `<div class="card"><pre>${log.join('\n')}</pre></div>`
  renderGeneratedTable()
  renderDashboard()
}

function renderGeneratedTable(){
  const rows = state.generated.slice().sort((a,b)=> (a.date+a.store_id+a.slot).localeCompare(b.date+b.store_id+b.slot))
  if(rows.length===0){ $('#shiftTable').innerHTML='<p class="hint">まだ生成されていません。</p>'; return }
  const header = ['date','store_id','slot','employee_id','role']
  let html = '<table class="table"><thead><tr>'+header.map(h=>`<th>${h}</th>`).join('')+'</tr></thead><tbody>'
  html += rows.map(r=> '<tr>'+ header.map(h=>`<td>${r[h]??''}</td>`).join('') +'</tr>').join('')
  html += '</tbody></table>'
  $('#shiftTable').innerHTML = html
}

function renderDashboard(){
  // Aggregate per date/store/slot whether requirements met
  const map = new Map()
  state.generated.forEach(g=>{
    const key = `${g.date}#${g.store_id}#${g.slot}`
    if(!map.has(key)) map.set(key, {ph:0, cl:0, total:0})
    const o = map.get(key)
    o.total++
    if((g.role||'')==='pharmacist') o.ph++
    if((g.role||'')==='clerk') o.cl++
  })
  const storeById = new Map(state.stores.map(s=>[s.store_id,s]))
  let html = ''
  map.forEach((v,key)=>{
    const [date, storeId, slot] = key.split('#')
    const store = storeById.get(storeId)||{min_staff_total:0,min_pharmacists:0,min_clerks:0,store_name:storeId}
    const ok = v.total>=Number(store.min_staff_total||0) && v.ph>=Number(store.min_pharmacists||0) && v.cl>=Number(store.min_clerks||0)
    const badge = ok? '<span class="badge ok">OK</span>' : '<span class="badge err">未充足</span>'
    html += `<div class="card"><strong>${date} ${store.store_name} <span class="slot">${slot}</span></strong> ${badge}<br/>
    必要: 合計${store.min_staff_total}/薬${store.min_pharmacists}/事${store.min_clerks} → 実績: 合計${v.total}/薬${v.ph}/事${v.cl}</div>`
  })
  if(!html) html = '<p class="hint">生成済みデータがありません。</p>'
  $('#dashboardContent').innerHTML = html
}

// ===== Export =====
$('#downloadGenerated').addEventListener('click', ()=>{
  const csv = toCSV(state.generated)
  download('generated_shifts.csv', csv)
})
$('#downloadKOT').addEventListener('click', ()=>{
  const storeById = new Map(state.stores.map(s=>[s.store_id,s]))
  const out = []
  state.generated.forEach(g=>{
    const store = storeById.get(g.store_id)
    if(!store) return
    const openMin = timeStrToMin(store.open_time||'09:00')
    const closeMin = timeStrToMin(store.close_time||'19:00')
    const split = timeStrToMin($('#splitTime').value||'13:00')
    const startMin = (g.slot==='AM')? openMin : Math.max(split, openMin)
    const endMin = (g.slot==='AM')? Math.min(split, closeMin) : closeMin
    const row = {
      employee_id: g.employee_id,
      date: g.date,
      clock_in: minToTimeStr(startMin),
      clock_out: minToTimeStr(endMin),
      break_minutes: (g.slot==='AM')? 0 : 45, // TODO: ルール化
      store_id: g.store_id,
      memo: '自動割当'
    }
    out.append? out.append(row) : out.push(row)
  })
  download('kot_export.csv', toCSV(out))
})

// ===== Init =====
loadLS(); previewData()
$('#generateBtn').addEventListener('click', generateShifts)
