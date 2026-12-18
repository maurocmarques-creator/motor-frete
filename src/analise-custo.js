// analise-custo.js — aba "Análise de custo": custo por kg de coleta, transferência e entrega
// a partir da tela 147 do Brudam (relatório de custo por operação), importada na própria tela
// (arquivo .xls/.html exportado pelo Brudam ou .xlsx). Filtros: serviço, base e cliente.
//
// Medidas (para cada custo): MÉDIA = soma dos custos ÷ soma dos pesos (custo real por kg) e
// MEDIANA = valor típico por CT-e (custo ÷ peso de cada CT-e). A tabela estatística quebra por
// faixa de peso ou por responsável e mostra P25/P75; na lista, o custo/kg acima do P75 da faixa
// de peso aparece em vermelho. Mediana/P25/P75 usam só os CT-e que têm aquele custo (> 0).
//
// Fica de fora (marcado por padrão, dá para desligar): CT-e complementar, serviço de repasse e
// serviço logístico — não fazem parte da análise de custo por kg.

let _ancLinhas = [];       // todas as linhas importadas
let _ancHdr = [];          // cabeçalho da tela 147 (para a exportação)
let _ancArquivos = [];     // arquivos importados: { nome, n }
let _ancLista = [];        // linhas depois dos filtros (as que aparecem na lista)
let _ancBase = [];         // linhas que entram nas contas: as da lista que estão marcadas
let _ancDesm = new Set();  // minutas desmarcadas na lista: ficam fora dos cartões e quadros (para calibrar a análise)
const _ancSel = { servico: new Set(), cliente: new Set(), base: new Set(), trecho: new Set() };   // marcados nos filtros de cliente e base (vazio = todos)
const ANC_MULTI = { servico: ['serviços', 'Todos os serviços', 'servico'], cliente: ['clientes', 'Todos os clientes', 'cliente'], base: ['bases', 'Todas as bases', 'base'], trecho: ['trechos', 'Todos os trechos', 'zonas'] };
const ANC_SEM_TRECHO = '(sem trecho)';
// valores de um CT-e para o filtro (trecho é uma lista; os demais, um valor)
function ancValores(c, tipo) {
  if (tipo === 'trecho') return c.zonas.length ? c.zonas : [ANC_SEM_TRECHO];
  return c[ANC_MULTI[tipo][2]] ? [c[ANC_MULTI[tipo][2]]] : [];
}
let _ancZonaMapa = new Map();      // 'CIDADE|UF' -> [zonas] (Trecho do Motor + arquivo de zonas importado)
let _ancZonasExtras = [];          // zonas importadas por arquivo: [{ zona, cidade, uf }]
let _ancOrd = null;        // { k: 'coleta'|'entrega'|'transf'|'frete', d: -1 | 1 }
let _ancDropOk = false;
// Frete mínimo: relatório FRETE MINIMO do Brudam (MINUTA, MEMO, ULTIMO MEMO) importado à mão. As minutas com a expressão
// FRETE MINIMO no memo saem da análise principal e ficam na aba "Frete mínimo" (mesmos filtros, cartões e quadros).
let _ancFMin = new Set();     // minutas com FRETE MINIMO
let _ancFMinInfo = null;      // { nome, total, fm }
let _ancAba = 'analise';      // 'analise' | 'fm' | 'reaj'
const ANC_LIM_TELA = 500;

const ANC_FAIXAS = [[0, 50, 'até 50 kg'], [50, 100, '51 a 100 kg'], [100, 300, '101 a 300 kg'],
  [300, 1000, '301 a 1.000 kg'], [1000, Infinity, 'acima de 1.000 kg']];
const ANC_CUSTOS = { coleta: 'Coleta', entrega: 'Entrega', transf: 'Transferência' };
const ANC_RESP = { coleta: 'RESP. COLETA', entrega: 'RESP. ENTREGA', transf: 'RESP. TRANSF' };

// ---------- utilidades ----------
// Soma de todos os custos do CT-e (operacionais + seguro, outros, difal, despacho + ICMS/ISS, imposto e comissão)
function ancCustoTotal(c) { const k = c.custos; return k.coleta + k.entrega + k.transf + k.seguro + k.outros + k.difal + k.desp + c.icms + c.imposto + c.comis; }
function ancNum(v) {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace('%', '').trim();
  if (!s) return 0;
  return s.includes(',') ? (parseFloat(s.replace(/\./g, '').replace(',', '.')) || 0) : (parseFloat(s) || 0);
}
function ancFmt(v, d = 2) {
  return (v == null || isNaN(v)) ? '' : v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function ancPct(v) { return (v == null || !isFinite(v)) ? '' : ancFmt(v * 100, 2) + '%'; }
function ancQuantil(arr, q) {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y), pos = (a.length - 1) * q, b = Math.floor(pos), r = pos - b;
  return a[b + 1] !== undefined ? a[b] + r * (a[b + 1] - a[b]) : a[b];
}
function ancFaixaDe(p) { const i = ANC_FAIXAS.findIndex(f => p > f[0] && p <= f[1]); return i < 0 ? 0 : i; }
function ancIsoData(v) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(v ?? '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}
function ancSoma(lista, f) { return lista.reduce((s, c) => s + (f(c) || 0), 0); }
function ancOutrosCusto(c) { return c.custos.outros + c.custos.difal + c.custos.desp; }
function ancSomaCustos(c) { return c.icms + c.custos.seguro + ancOutrosCusto(c) + c.imposto + c.comis; }

// Média (soma/soma) e mediana por CT-e de um custo; lista = linhas do filtro
function ancEstat(lista, valor) {
  const L = lista.filter(c => c.peso > 0 && valor(c) > 0), v = L.map(c => valor(c) / c.peso);
  const pesoT = ancSoma(L, c => c.peso), custoT = ancSoma(L, valor);
  return { n: L.length, pesoT, custoT, pond: pesoT ? custoT / pesoT : 0, med: ancQuantil(v, .5),
    p25: ancQuantil(v, .25), p75: ancQuantil(v, .75), max: v.length ? Math.max(...v) : 0 };
}

// ---------- zonas (cidade de destino -> zona) ----------
function ancChaveCidade(cidade, uf) { return freteNorm(cidade) + '|' + String(uf || '').toUpperCase().trim(); }
function ancDestinoPartes(d) {
  const m = /^(.*?)\s*-\s*([A-Za-z]{2})\s*$/.exec(String(d || '').trim());
  return m ? { cidade: m[1], uf: m[2].toUpperCase() } : { cidade: String(d || ''), uf: '' };
}
// Padrão desta análise: trechos do Cidaten (dist/cidaten-trechos.json, gerado por gerar-cidaten.py a partir da planilha Cidaten):
// trecho = UF + tarifa (ex.: "SP CAPITAL", "SP INTERIOR 3"). Se o usuário importar um arquivo de trechos/zonas, ele vale no lugar do padrão
// ("Voltar ao padrão" desfaz). Sem o JSON (ex.: offline), usa os Trechos do Cadastro do Motor.
let _ancCidaten = null;   // null = ainda não tentou; false = não carregou; objeto = carregado
async function ancCarregarCidaten() {
  if (_ancCidaten !== null) return _ancCidaten;
  const cfgA = (MF.cfg && MF.cfg.analiseCusto) || {};
  // Tenta, em ordem: endereço configurado, pasta do próprio script e cópias publicadas (a página que usa o Motor pode carregá-lo de outro jeito).
  const urls = [cfgA.trechosUrl, MF_SCRIPT_URL ? MF_SCRIPT_URL.replace(/[^/?#]*([?#].*)?$/, 'cidaten-trechos.json') : '',
    `https://cdn.jsdelivr.net/gh/maurocmarques-creator/motor-frete@v${MF.versao}/dist/cidaten-trechos.json`,
    'https://maurocmarques-creator.github.io/motor-frete/dist/cidaten-trechos.json'].filter(Boolean);
  _ancCidaten = false;
  for (const url of urls) {
    try { const r = await fetch(url); if (r.ok) { const j = await r.json(); if (j && j.trechos) { _ancCidaten = j; break; } } } catch (e) { /* tenta a próxima */ }
  }
  return _ancCidaten;
}
async function ancMontarZonas() {
  const mapa = new Map();
  const add = (z, cid, uf) => { const k = ancChaveCidade(cid, uf); if (!mapa.has(k)) mapa.set(k, []); if (!mapa.get(k).includes(z)) mapa.get(k).push(z); };
  let fonte;
  if (_ancZonasExtras.length) {
    _ancZonasExtras.forEach(x => add(x.zona, x.cidade, x.uf));
    fonte = 'arquivo importado';
  } else {
    const cid = await ancCarregarCidaten();
    if (cid && cid.trechos) { cid.trechos.forEach(t => t.cidades.forEach(c => add(t.nome, c, t.uf))); fonte = 'padrão Cidaten' + (cid.fonte ? ' (' + cid.fonte + ')' : ''); }
    else {
      try { const grupos = await lerGrupos(); grupos.forEach(g => (g.cidades || []).forEach(c => add(g.nome, c.nome, c.uf))); } catch (e) { /* sem banco */ }
      fonte = 'Trecho do Motor';
    }
  }
  _ancZonaMapa = mapa;
  const zs = new Set(); mapa.forEach(l => l.forEach(z => zs.add(z)));
  const info = document.getElementById('anc-zonas-info');
  if (info) { info.style.color = '#64748b'; info.textContent = mapa.size ? `Trechos: ${mapa.size} cidades em ${zs.size} trechos — ${fonte}` : 'Sem trechos cadastrados (use Cadastro > Trecho ou importe um arquivo de trechos/zonas).'; }
  ancCruzarZonas();
}
async function ancZonasPadrao() { _ancZonasExtras = []; await ancMontarZonas(); ancMontarFiltros(false); ancAplicar(); }
// Trecho mostrado na lista: o escolhido no filtro (se a cidade pertence a ele); senão o primeiro, com (+n) quando há mais de um.
function ancZonaTexto(c) {
  if (!c.zonas.length) return '';
  const escolhido = c.zonas.find(z => _ancSel.trecho.has(z));
  if (escolhido) return escolhido + (c.zonas.length > 1 ? ' (+' + (c.zonas.length - 1) + ')' : '');
  return c.zonas[0] + (c.zonas.length > 1 ? ' (+' + (c.zonas.length - 1) + ')' : '');
}
function ancCruzarZonas() {
  _ancLinhas.forEach(c => { const p = ancDestinoPartes(c.destino); c.zonas = _ancZonaMapa.get(ancChaveCidade(p.cidade, p.uf)) || []; });
}
async function ancImportarZonas(arquivo) {
  const info = document.getElementById('anc-zonas-info');
  try {
    if (!window.XLSX) await mfCarregarScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
    const wb = window.XLSX.read(await arquivo.arrayBuffer(), { type: 'array' });
    const aoa = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
    const hd = (aoa[0] || []).map(x => freteNorm(x));
    const iz = hd.findIndex(h => h === 'NOME ZONA') >= 0 ? hd.findIndex(h => h === 'NOME ZONA') : hd.findIndex(h => h.includes('ZONA') && !h.startsWith('COD')), ic = hd.findIndex(h => h.startsWith('CIDADE')), iu = hd.findIndex(h => h === 'UF');
    if (iz < 0 || ic < 0) throw new Error('Colunas "Nome Zona" e "Cidade - UF" (ou Cidade + UF) não encontradas.');
    const novos = [];
    for (let i = 1; i < aoa.length; i++) {
      const r = aoa[i]; const z = String(r[iz] || '').trim(); if (!z) continue;
      let cid = String(r[ic] || '').trim(), uf = iu >= 0 ? String(r[iu] || '').trim() : '';
      if (!uf) { const p = ancDestinoPartes(cid); cid = p.cidade; uf = p.uf; }
      if (cid) novos.push({ zona: z, cidade: cid, uf });
    }
    if (!novos.length) throw new Error('Nenhuma zona encontrada no arquivo.');
    _ancZonasExtras = novos;
    await ancMontarZonas(); ancMontarFiltros(false); ancAplicar();
  } catch (e) { console.error(e); if (info) { info.style.color = '#b91c1c'; info.textContent = e.message || 'Não foi possível ler o arquivo de zonas.'; } }
}
function ancEscolheuZonas(input) { const f = input.files && input.files[0]; if (f) ancImportarZonas(f); input.value = ''; }

// ---------- leitura da tela 147 ----------
// Lê um .xls (HTML do Brudam) ou .xlsx e devolve uma matriz de linhas/colunas.
async function ancLerAoa(arquivo) {
  const buf = await arquivo.arrayBuffer(), u8 = new Uint8Array(buf);
  const cab = new TextDecoder('utf-8').decode(u8.slice(0, 4096));
  let aoa;
  if (/<table|<style|<html/i.test(cab)) {   // o .xls do Brudam é HTML disfarçado
    const doc = new DOMParser().parseFromString(new TextDecoder('utf-8').decode(u8), 'text/html');
    aoa = [...doc.querySelectorAll('tr')].map(tr => [...tr.children].map(td => td.textContent.trim()));
  } else {
    if (!window.XLSX) await mfCarregarScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
    const wb = window.XLSX.read(buf, { type: 'array' });
    aoa = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
  }
  return aoa;
}
async function ancLerArquivo(arquivo) {   // devolve as linhas com .arquivo = nome do arquivo
  const aoa = await ancLerAoa(arquivo);
  const h = aoa.findIndex(r => r && freteNorm(r[0]) === 'MINUTA');
  if (h < 0) throw new Error('Cabeçalho "MINUTA" não encontrado: use o arquivo da tela 147 (relatório de custo por operação).');
  const hd = aoa[h].map(x => freteNorm(x));
  const ix = n => hd.indexOf(n);
  const falta = ['FRETE', 'PESO', 'CUSTO COLETA', 'CUSTO ENTREGA', 'CUSTO TRANSF'].filter(n => ix(n) < 0);
  if (falta.length) throw new Error('Colunas ausentes na tela 147: ' + falta.join(', '));
  const g = (r, n) => (ix(n) >= 0 ? r[ix(n)] : '');
  const linhas = [];
  for (let i = h + 1; i < aoa.length; i++) {
    const r = aoa[i];
    if (!r || !/^\d+$/.test(String(r[0]).trim()) || r.length < 20) continue;   // ignora linhas de total
    if (!String(g(r, 'DESTINO')).trim() || !String(g(r, 'TIPO CTE')).trim()) continue;
    const c = {
      minuta: String(g(r, 'MINUTA')), base: String(g(r, 'BASE') || '').trim(), data: ancIsoData(g(r, 'DATA')),
      cliente: String(g(r, 'CLIENTE TOMADOR') || '').trim(), servico: String(g(r, 'SERVICO') || '').trim(),
      tipo: String(g(r, 'TIPO CTE') || '').trim(), destino: String(g(r, 'DESTINO') || '').trim(),
      nf: ancNum(g(r, 'VALOR NF')), frete: ancNum(g(r, 'FRETE')), peso: ancNum(g(r, 'PESO')),
      icms: ancNum(g(r, 'ICMS/ISS')), imposto: ancNum(g(r, ix('IMPOSTO') >= 0 ? 'IMPOSTO' : 'IMPOSTO (CBS)')), ibs: ancNum(g(r, 'IBS')), comis: ancNum(g(r, 'COMIS')), lucro: ancNum(g(r, 'LUCRO LIQ')),
      custos: { coleta: ancNum(g(r, 'CUSTO COLETA')), entrega: ancNum(g(r, 'CUSTO ENTREGA')), transf: ancNum(g(r, 'CUSTO TRANSF')),
        seguro: ancNum(g(r, 'SEGURO')), outros: ancNum(g(r, 'OUTROS')), difal: ancNum(g(r, 'DIFAL')), desp: ancNum(g(r, 'C.DESPACHO')) },
      resp: { coleta: String(g(r, 'RESP. COLETA') || '').trim(), entrega: String(g(r, 'RESP. ENTREGA') || '').trim(), transf: String(g(r, 'RESP. TRANSF') || '').trim() },
    };
    c.arquivo = arquivo.name; c.zonas = [];
    c.excl = /COMPLEM/i.test(c.tipo) ? 'complemento' : /REPASSE/i.test(c.servico) ? 'repasse' : /LOGISTIC/i.test(c.servico) ? 'logistico' : '';
    linhas.push(c);
  }
  if (!linhas.length) throw new Error('Nenhum CT-e encontrado no arquivo.');
  return { linhas, hdr: aoa[h].map(x => String(x ?? '').trim()) };
}

async function ancImportar(arquivos) {
  arquivos = [...arquivos];
  const msg = document.getElementById('anc-msg');
  msg.style.color = '#64748b';
  const erros = [];
  for (const arq of arquivos) {
    msg.textContent = 'Lendo "' + arq.name + '"...';
    try {
      const { linhas, hdr } = await ancLerArquivo(arq);
      const porMinuta = new Map(_ancLinhas.map(c => [c.minuta, c]));
      let novas = 0, trocadas = 0;
      linhas.forEach(c => { porMinuta.has(c.minuta) ? trocadas++ : novas++; porMinuta.set(c.minuta, c); });   // mesma minuta: vale a do arquivo mais novo
      _ancLinhas = [...porMinuta.values()];
      _ancHdr = hdr; _ancOrd = null;
      const existente = _ancArquivos.find(x => x.nome === arq.name);
      if (existente) { existente.n = linhas.length; } else _ancArquivos.push({ nome: arq.name, n: linhas.length });
      if (trocadas) erros.push(`"${arq.name}": ${trocadas} CT-e já estavam importados e foram atualizados.`);
    } catch (e) {
      console.error(e);
      erros.push(`"${arq.name}": ${e.message || 'não foi possível ler o arquivo.'}`);
    }
  }
  ancCruzarZonas();
  msg.style.color = erros.some(x => !/atualizados\.$/.test(x)) ? '#b91c1c' : '#64748b';
  msg.textContent = erros.join(' ');
  ancMostrarArquivos();
  ancMontarFiltros(false);
  ancAplicar();
}
function ancEscolheu(input) { const f = input.files && input.files.length ? [...input.files] : []; if (f.length) ancImportar(f); input.value = ''; }
function ancMostrarArquivos() {
  document.getElementById('anc-arq-nome').innerHTML = _ancArquivos.map((a, i) =>
    `<span class="anc-chip">📄 ${cadEsc(a.nome)} (${a.n} CT-e) <b onclick="ancRemoverArquivo(${i})" title="Remover este arquivo" style="cursor:pointer;color:#b91c1c">✕</b></span>`).join('');
}
// remove um arquivo: as linhas dele saem; os demais arquivos são relidos da memória (guardamos a origem de cada linha)
function ancRemoverArquivo(i) {
  const nome = _ancArquivos[i] && _ancArquivos[i].nome;
  _ancArquivos.splice(i, 1);
  _ancLinhas = _ancLinhas.filter(c => c.arquivo !== nome);
  ancMostrarArquivos(); ancMontarFiltros(false); ancAplicar();
}
function ancLimpar() {
  _ancLinhas = []; _ancHdr = []; _ancArquivos = []; _ancLista = []; _ancBase = []; _ancDesm = new Set(); _ancOrd = null; _ancFMin = new Set(); _ancFMinInfo = null; _ancAba = 'analise'; ancMostrarFMin();
  document.getElementById('anc-msg').textContent = '';
  ancMostrarArquivos();
  ancMontarFiltros(true);
  ancAplicar();
}

// ---------- tela ----------
async function carregarAnaliseCusto() {
  if (!window._ancFechaOk) { window._ancFechaOk = true; document.addEventListener('click', e => { if (!e.target.closest('.anc-multi')) document.querySelectorAll('.anc-multi-painel').forEach(p => { p.style.display = 'none'; }); }); }
  if (!_ancZonaMapa.size) { await ancMontarZonas(); ancMontarFiltros(false); ancAplicar(); }
  const drop = document.getElementById('anc-drop');
  if (drop && !_ancDropOk) {
    _ancDropOk = true;
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('sobre'); }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('sobre'); }));
    drop.addEventListener('drop', e => { const f = e.dataTransfer.files ? [...e.dataTransfer.files] : []; if (f.length) ancImportar(f); });
  }
  ancMontarFiltros(false);
  ancAplicar();
}

function ancMontarFiltros(zerar) {
  const encher = (id, valores, rotulo) => {
    const sel = document.getElementById(id), atual = zerar ? '' : sel.value;
    sel.innerHTML = `<option value="">${rotulo}</option>` +
      valores.map(v => `<option value="${cadEsc(v)}"${v === atual ? ' selected' : ''}>${cadEsc(v)}</option>`).join('');
  };
  const u = k => [...new Set(_ancLinhas.map(c => c[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const meses = [...new Set(_ancLinhas.map(c => c.data.slice(0, 7)).filter(Boolean))].sort().reverse();
  { const sel = document.getElementById('anc-f-mes'), atual = zerar ? '' : sel.value;
    sel.innerHTML = '<option value="">Todos os meses</option>' + meses.map(m => `<option value="${m}"${m === atual ? ' selected' : ''}>${cadEsc(mfMesNome(m))}</option>`).join(''); }
  ['servico', 'cliente', 'base', 'trecho'].forEach(tipo => {
    if (zerar) _ancSel[tipo] = new Set();
    const existentes = new Set(_ancLinhas.flatMap(c => ancValores(c, tipo)));
    _ancSel[tipo] = new Set([..._ancSel[tipo]].filter(n => existentes.has(n)));   // tira da seleção quem não existe mais
    ancMultiRender(tipo);
  });
}

// ---------- filtros com mais de uma escolha (cliente e base) ----------
function ancMultiAbrir(tipo, ev) {
  if (ev) ev.stopPropagation();
  document.querySelectorAll('.anc-multi-painel').forEach(p => { if (p.id !== `anc-p-${tipo}`) p.style.display = 'none'; });
  const p = document.getElementById(`anc-p-${tipo}`);
  p.style.display = p.style.display === 'none' ? 'block' : 'none';
  if (p.style.display === 'block') { document.getElementById(`anc-b-${tipo}`).focus(); ancMultiRender(tipo); }
}
function ancMultiRender(tipo) {
  const cont = {};
  _ancLinhas.forEach(c => ancValores(c, tipo).forEach(v => { cont[v] = cont[v] || 0; }));
  _ancLinhas.filter(c => ancPassa(c, tipo)).forEach(c => ancValores(c, tipo).forEach(v => { cont[v]++; }));
  const busca = freteNorm(document.getElementById(`anc-b-${tipo}`).value), sel = _ancSel[tipo];
  const nomes = Object.keys(cont).sort((a, b) => a.localeCompare(b, 'pt-BR')).filter(n => !busca || freteNorm(n).includes(busca));
  document.getElementById(`anc-l-${tipo}`).innerHTML = nomes.length ? nomes.map(n =>
    `<label class="anc-multi-item"${cont[n] ? '' : ' style="opacity:.45"'}><input type="checkbox" ${sel.has(n) ? 'checked' : ''} onchange="ancMultiToggle('${tipo}',this.getAttribute('data-n'),this.checked)" data-n="${cadEsc(n)}"> ${cadEsc(n)} <small>(${cont[n]})</small></label>`).join('')
    : '<div style="font-size:.76rem;color:#94a3b8;padding:6px">Nada para escolher.</div>';
  const n = sel.size;
  document.getElementById(`anc-btn-${tipo}`).textContent = (n === 0 ? ANC_MULTI[tipo][1] : n === 1 ? [...sel][0] : `${n} ${ANC_MULTI[tipo][0]} selecionados`) + ' ▾';
}
function ancMultiToggle(tipo, nome, marcado) {
  marcado ? _ancSel[tipo].add(nome) : _ancSel[tipo].delete(nome);
  ancMultiRender(tipo); ancAplicar();
}
function ancMultiTodos(tipo, marcar) {
  const busca = freteNorm(document.getElementById(`anc-b-${tipo}`).value);
  [...new Set(_ancLinhas.flatMap(c => ancValores(c, tipo)))].filter(n => !busca || freteNorm(n).includes(busca))
    .forEach(n => marcar ? _ancSel[tipo].add(n) : _ancSel[tipo].delete(n));
  ancMultiRender(tipo); ancAplicar();
}


// O CT-e passa nos filtros? `exceto` = filtro de lista a ignorar (para contar as opções dele considerando os demais filtros).
function ancPassa(c, exceto) {
  const mes = document.getElementById('anc-f-mes').value, tirar = document.getElementById('anc-f-excl').checked;
  if (mes && c.data.slice(0, 7) !== mes) return false;
  if (tirar && c.excl) return false;
  if (_ancAba === 'reaj') { if (!document.getElementById('rj-fm').checked && _ancFMin.has(c.minuta)) return false; }   // reajuste: com ou sem frete mínimo
  else if (_ancFMin.has(c.minuta) !== (_ancAba === 'fm')) return false;   // frete mínimo só aparece na própria aba
  return ['servico', 'cliente', 'base', 'trecho'].every(k => k === exceto || !_ancSel[k].size || ancValores(c, k).some(x => _ancSel[k].has(x)));
}
function ancAplicar() {
  _ancLista = _ancLinhas.filter(c => ancPassa(c));
  _ancBase = _ancLista.filter(c => !_ancDesm.has(c.minuta));
  ['servico', 'cliente', 'base', 'trecho'].forEach(ancMultiRender);   // os números das listas acompanham os demais filtros
  ancRenderAbas();
  ancRenderResumo();
  const rj = _ancAba === 'reaj';   // na aba Reajuste somem os quadros de custo/kg e a lista; aparece o recálculo
  ['anc-sec-estat', 'anc-sec-lista'].forEach(id => { const e = document.getElementById(id); if (e) e.style.display = rj ? 'none' : ''; });
  document.getElementById('anc-reaj').style.display = rj ? '' : 'none';
  if (rj) ancRenderReaj(); else { ancRenderEstat(); ancRenderTabela(); }
}

// ---------- aba lateral: Frete mínimo ----------
async function ancEscolheuFMin(input) {
  const f = input.files && input.files[0]; input.value = '';
  if (!f) return;
  const msg = document.getElementById('anc-fm-msg');
  try {
    const aoa = await ancLerAoa(f);
    const h = aoa.findIndex(r => r && freteNorm(r[0]) === 'MINUTA');
    if (h < 0) throw new Error('Coluna MINUTA não encontrada: use o relatório FRETE MINIMO do Brudam (MINUTA, MEMO, ULTIMO MEMO).');
    const hd = aoa[h].map(x => freteNorm(x)), im = hd.indexOf('MEMO'), iu = hd.indexOf('ULTIMO MEMO');
    const fm = new Set(); let total = 0;
    for (let i = h + 1; i < aoa.length; i++) {
      const r = aoa[i]; if (!r || !String(r[0] ?? '').trim()) continue;
      total++;
      const memo = [im >= 0 ? r[im] : '', iu >= 0 ? r[iu] : ''].map(x => String(x || '')).join(' ');
      if (/FRETE\s*MINIMO/i.test(freteNorm(memo))) fm.add(String(r[0]).trim());
    }
    _ancFMin = fm; _ancFMinInfo = { nome: f.name, total, fm: fm.size };
    msg.style.color = '#64748b';
    ancMostrarFMin();
    ancMontarFiltros(false); ancAplicar();
  } catch (e) { msg.style.color = '#b91c1c'; msg.textContent = 'Erro: ' + e.message; }
}
function ancMostrarFMin() {
  const el = document.getElementById('anc-fm-msg'); if (!el) return;
  el.innerHTML = _ancFMinInfo ? `<span class="anc-chip">📄 ${cadEsc(_ancFMinInfo.nome)} — ${_ancFMinInfo.total} minutas, ${_ancFMinInfo.fm} com FRETE MINIMO <b onclick="ancFMinLimpar()" title="Remover o relatório" style="cursor:pointer;color:#b91c1c">✕</b></span>` : '';
}
function ancFMinLimpar() {
  _ancFMin = new Set(); _ancFMinInfo = null; _ancAba = 'analise';
  ancMostrarFMin(); ancMontarFiltros(false); ancAplicar();
}
function ancAba(aba) { _ancAba = aba; ancMontarFiltros(false); ancAplicar(); }
function ancRenderAbas() {
  const el = document.getElementById('anc-abas'); if (!el) return;
  const nFM = _ancLinhas.filter(c => _ancFMin.has(c.minuta)).length;
  if (!_ancFMinInfo && _ancAba === 'fm') _ancAba = 'analise';
  const b = (id, rot) => `<button type="button" class="anc-aba${_ancAba === id ? ' ativa' : ''}" onclick="ancAba('${id}')">${rot}</button>`;
  el.innerHTML = b('analise', '📊 Análise') + b('fm', `📦 Frete mínimo (${nFM})`) + b('reaj', '💲 Reajuste de tabela');
  document.getElementById('anc-titulo').textContent = _ancAba === 'fm' ? 'Frete mínimo — CT-e fora da análise principal' : _ancAba === 'reaj' ? 'Reajuste de tabela — impacto no histórico' : 'Análise de custo — custo por kg de coleta, transferência e entrega';
}

// Marca/desmarca minutas na lista: só as marcadas entram nos cartões e quadros.
function ancMarcar(minuta, marcado) { marcado ? _ancDesm.delete(minuta) : _ancDesm.add(minuta); ancAplicar(); }
function ancMarcarTodas(marcado) { _ancLista.forEach(c => marcado ? _ancDesm.delete(c.minuta) : _ancDesm.add(c.minuta)); ancAplicar(); }

// Quando os filtros não deixam nenhum CT-e, diz qual filtro está tirando tudo e quantos apareceriam sem ele.
function ancAvisoVazio() {
  if (_ancLista.length || !_ancLinhas.length) return '';
  const rot = { servico: 'Serviço', cliente: 'Cliente', base: 'Base', trecho: 'Trecho' };
  const dicas = ['servico', 'cliente', 'base', 'trecho'].filter(k => _ancSel[k].size)
    .map(k => [rot[k], _ancLinhas.filter(c => ancPassa(c, k)).length]).filter(x => x[1] > 0)
    .map(x => `sem o filtro de <b>${x[0]}</b> apareceriam ${x[1]} CT-e`);
  const aba = _ancAba === 'fm' ? ' na aba Frete mínimo' : (_ancFMinInfo ? ' na análise (os de frete mínimo ficam na outra aba)' : '');
  return `<div style="flex-basis:100%;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:8px 12px;font-size:.8rem;color:#9a3412;margin-bottom:8px">Nenhum CT-e com esses filtros${aba}.${dicas.length ? ' ' + dicas.join('; ') + '.' : ''}</div>`;
}
function ancRenderResumo() {
  const el = document.getElementById('anc-resumo');
  if (!_ancLinhas.length) { el.innerHTML = '<div style="font-size:.8rem;color:#64748b">Importe a tela 147 para ver a análise.</div>'; return; }
  const aviso = ancAvisoVazio();
  const rows = _ancBase, F = ancSoma(rows, c => c.frete), L = ancSoma(rows, c => c.lucro), PESO = ancSoma(rows, c => c.peso);
  const card = (rot, val, linhas) => `<div class="aud-card"><div class="aud-card-rot">${rot}</div><div class="aud-card-val">${val}</div>${(linhas || []).map(l => `<div style="font-size:.72rem;color:#475569">${l}</div>`).join('')}</div>`;
  const kg = (valor, titulo) => {
    const e = ancEstat(rows, valor);
    return [`média: <b>R$ ${ancFmt(PESO ? ancSoma(rows, valor) / PESO : 0)}</b>`, `mediana: <b>R$ ${ancFmt(e.med)}</b>`];
  };
  const somaMed = ancQuantil(rows.filter(c => c.peso > 0 && ancSomaCustos(c) > 0).map(c => ancSomaCustos(c) / c.peso), .5);
  const fretMed = ancQuantil(rows.filter(c => c.peso > 0 && c.frete > 0).map(c => c.frete / c.peso), .5);
  const html = [
    card('Frete', ancFmt(F), [`média: <b>R$ ${ancFmt(PESO ? F / PESO : 0)}</b>`, `mediana: <b>R$ ${ancFmt(fretMed)}</b>`]),
    ...Object.keys(ANC_CUSTOS).map(k => card('Custo de ' + ANC_CUSTOS[k], ancFmt(ancSoma(rows, c => c.custos[k])), kg(c => c.custos[k]))),
    card('Soma: ICMS + Seguro + Outros + Impostos + Comissão', ancFmt(ancSoma(rows, ancSomaCustos)),
      [`média: <b>R$ ${ancFmt(PESO ? ancSoma(rows, ancSomaCustos) / PESO : 0)}</b>`, `mediana: <b>R$ ${ancFmt(somaMed)}</b>`]),
    card('Lucro/Prejuízo', `<span style="color:${L < 0 ? '#dc2626' : '#16a34a'}">${ancFmt(L)}</span>`),
    card('Margem %', ancPct(F ? L / F : 0)),
    card(_ancAba === 'fm' ? 'CT-e em frete mínimo' : 'CT-e na análise', String(rows.length), [`de ${_ancLinhas.length} importados`, `${ancFmt(PESO)} kg`].concat(_ancLista.length > rows.length ? [`<b style="color:#b45309">${_ancLista.length - rows.length} desmarcada(s)</b> na lista`] : [])),
  ];
  el.innerHTML = aviso + html.join('');
}

// Monta a tabela de custo por kg (por faixa de peso ou por responsável) para uma lista de CT-e.
function ancEstatHtml(base, por) {
  const ks = ['coleta', 'transf', 'entrega'];
  const td = x => `<td style="text-align:right">${x}</td>`;
  // grupos: { nome, todas (CT-e do grupo), porCusto: { coleta: [...], transf: [...], entrega: [...] } }
  let grupos;
  if (por === 'faixa') {
    grupos = ANC_FAIXAS.map((f, i) => { const l = base.filter(c => ancFaixaDe(c.peso) === i); return { nome: f[2], todas: l, porCusto: { coleta: l, transf: l, entrega: l } }; });
  } else {   // por responsável: cada custo considera os CT-e em que o nome é o responsável daquele custo
    const nomes = new Set();
    base.forEach(c => ks.forEach(k => { if (c.resp[k]) nomes.add(c.resp[k]); }));
    grupos = [...nomes].map(n => ({ nome: n, todas: base.filter(c => ks.some(k => c.resp[k] === n)),
      porCusto: Object.fromEntries(ks.map(k => [k, base.filter(c => c.resp[k] === n)])) }));
    const custoResp = g => ks.reduce((s, k) => s + ancSoma(g.porCusto[k], c => c.custos[k]), 0);   // só os custos de que o nome é responsável
    grupos.sort((x, y) => custoResp(y) - custoResp(x));
  }
  grupos.push({ nome: 'Total', todas: base, porCusto: { coleta: base, transf: base, entrega: base } });
  // compacto: totais em R$ e kg sem centavos (o valor exato aparece ao passar o mouse); R$/kg com 2 casas
  const inteiro = v => ancFmt(Math.round(v), 0), R = 'text-align:right';
  const verm = v => v < 0 ? 'color:#dc2626;' : '';
  const sub = () => `<th style="${R}">R$</th><th style="${R}">Média/kg</th><th style="${R}">Mediana/kg</th>`;
  let h = `<thead><tr><th rowspan="2" style="vertical-align:bottom">${por === 'faixa' ? 'Faixa de peso' : 'Responsável'}</th><th rowspan="2" style="${R};vertical-align:bottom">CT-e</th><th rowspan="2" style="${R};vertical-align:bottom">Peso (kg)</th>` +
    `<th colspan="3" style="text-align:center;border-left:1px solid #fff">Resultado</th>` +
    ks.map(k => `<th colspan="3" style="text-align:center;border-left:1px solid #fff">Custo ${ANC_CUSTOS[k].toLowerCase()}</th>`).join('') +
    `<th colspan="3" style="text-align:center;border-left:1px solid #fff">Por kg (all in)</th>` +
    `</tr><tr><th style="${R}">Faturamento</th><th style="${R}">Líquido</th><th style="${R}">Margem</th>${ks.map(sub).join('')}<th style="${R}">Faturamento/kg</th><th style="${R}">Custo operac./kg</th><th style="${R}">Custo total/kg</th></tr></thead><tbody>`;
  grupos.forEach(g => {
    const total = g.nome === 'Total', F = ancSoma(g.todas, c => c.frete), L = ancSoma(g.todas, c => c.lucro), pesoT = ancSoma(g.todas, c => c.peso);
    const CT = ancSoma(g.todas, c => ancCustoTotal(c));
    const CO = ancSoma(g.todas, c => c.custos.coleta + c.custos.transf + c.custos.entrega);
    const td = (x, st) => `<td style="${R};${st || ''}">${x}</td>`;
    h += `<tr${total ? ' style="font-weight:700;background:#eef2f7"' : ''}><td>${cadEsc(g.nome)}</td>${td(g.todas.length)}${td(inteiro(pesoT))}` +
      `<td style="${R};border-left:1px solid #e2e8f0" title="${ancFmt(F)}">${inteiro(F)}</td><td style="${R};${verm(L)}" title="${ancFmt(L)}">${inteiro(L)}</td><td style="${R};${verm(L)}">${F ? ancPct(L / F) : '—'}</td>` +
      ks.map(k => { const e = ancEstat(g.porCusto[k], c => c.custos[k]), fraco = e.n > 0 && e.n < 5;
        const dica = `${ancFmt(e.custoT)} — ${e.n} CT-e com custo${fraco ? ' (poucos CT-e: baixa confiança)' : ''}`;
        return `<td style="${R};border-left:1px solid #e2e8f0;${fraco ? 'opacity:.65' : ''}" title="${dica}">${e.n ? inteiro(e.custoT) + (fraco ? ' ⚠' : '') : '—'}</td>${td(e.n ? '<b>' + ancFmt(e.pond) + '</b>' : '—')}${td(e.n ? ancFmt(e.med) : '—')}`; }).join('') +
      `<td style="${R};border-left:1px solid #e2e8f0" title="Faturamento ÷ peso"><b>${pesoT ? ancFmt(F / pesoT) : '—'}</b></td><td style="${R}" title="(coleta + transferência + entrega) ÷ peso"><b>${pesoT ? ancFmt(CO / pesoT) : '—'}</b></td><td style="${R}${pesoT && CT > F ? ';background:#fde2e2;color:#b42318' : ''}" title="${pesoT && CT > F ? 'Custo total maior que o faturamento (prejuízo). ' : ''}Todos os custos (operacionais, seguro, outros, difal, despacho, ICMS/ISS, imposto e comissão) ÷ peso. Total: ${ancFmt(CT)}"><b>${pesoT ? ancFmt(CT / pesoT) : '—'}</b></td></tr>`;
  });
  return h + '</tbody>';
}

function ancRenderEstat() {
  const tb = document.getElementById('anc-estat'), box = document.getElementById('anc-estat-trechos');
  if (!_ancLinhas.length) { tb.innerHTML = ''; box.innerHTML = ''; return; }
  const por = document.getElementById('anc-kg-quebra').value;
  tb.innerHTML = ancEstatHtml(_ancBase, por);
  // Mais de um trecho escolhido: o mesmo quadro de cada trecho, um abaixo do outro (um CT-e entra em todos os trechos escolhidos a que pertence)
  const trechos = [..._ancSel.trecho].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  box.innerHTML = trechos.length < 2 ? '' : '<h3 style="margin:18px 0 6px">Por trecho</h3>' + trechos.map(z => {
    const l = _ancBase.filter(c => ancValores(c, 'trecho').includes(z));
    return `<div style="margin-bottom:14px"><div style="font-weight:700;color:var(--primary);margin:0 0 4px">${cadEsc(z)} <small style="font-weight:400;color:#64748b">— ${l.length} CT-e</small></div>` +
      (l.length ? `<div style="overflow-x:auto"><table class="anc-compacta">${ancEstatHtml(l, por)}</table></div>` : '<div style="font-size:.78rem;color:#94a3b8">Nenhum CT-e neste trecho com os filtros atuais.</div>') + '</div>';
  }).join('');
}

// custo/kg de uma linha (0 quando não há custo ou peso)
function ancKg(c, k) { const v = k === 'frete' ? c.frete : c.custos[k]; return c.peso > 0 ? v / c.peso : 0; }

function ancOrdenar(k) {
  _ancOrd = (_ancOrd && _ancOrd.k === k) ? { k, d: -_ancOrd.d } : { k, d: -1 };   // 1º clique: maior → menor
  ancRenderTabela();
}

function ancRenderTabela() {
  const tb = document.getElementById('anc-tb'), th = document.getElementById('anc-thead'), rod = document.getElementById('anc-rodape');
  const cols = [['frete', 'Frete/kg'], ['coleta', 'Coleta/kg'], ['entrega', 'Entrega/kg'], ['transf', 'Transf./kg']];
  const seta = k => (_ancOrd && _ancOrd.k === k ? (_ancOrd.d < 0 ? ' ▼' : ' ▲') : ' ⇅');
  const R = 'text-align:right';
  const todas = _ancLista.length && _ancLista.every(c => !_ancDesm.has(c.minuta));
  th.innerHTML = `<tr><th title="Marcar/desmarcar todas as minutas da lista"><input type="checkbox" ${todas ? 'checked' : ''} onchange="ancMarcarTodas(this.checked)"></th><th>Minuta</th><th>Data</th><th>Base</th><th>Cliente</th><th>Serviço</th><th>Destino</th><th>Trecho</th><th style="${R}">Peso (kg)</th><th style="${R}">Valor NF</th><th style="${R}">Frete</th>` +
    `<th style="${R};cursor:pointer;background:#2563a8" onclick="ancOrdenar('frete')" title="Clique para ordenar">Frete/kg${seta('frete')}</th>` +
    ['coleta', 'entrega', 'transf'].map(k => `<th style="${R}">${ANC_CUSTOS[k]}</th><th style="${R};cursor:pointer;background:#2563a8" onclick="ancOrdenar('${k}')" title="Clique para ordenar (maior ↔ menor)">${ANC_CUSTOS[k]}/kg${seta(k)}</th>`).join('') +
    `<th style="${R}">Lucro</th><th style="${R}">Margem</th></tr>`;
  if (!_ancLista.length) {
    tb.innerHTML = `<tr><td colspan="20" style="color:#64748b">${_ancLinhas.length ? 'Nenhum CT-e com esses filtros.' : 'Nenhum arquivo importado.'}</td></tr>`;
    rod.textContent = '';
    return;
  }
  // limite P75 por faixa de peso (só faixas com 5+ CT-e) para o destaque em vermelho
  const p75 = {};
  ['coleta', 'entrega', 'transf'].forEach(k => { p75[k] = ANC_FAIXAS.map((f, i) => { const e = ancEstat(_ancBase.filter(c => ancFaixaDe(c.peso) === i), c => c.custos[k]); return e.n >= 5 ? e.p75 : Infinity; }); });
  let rows = _ancLista;
  if (_ancOrd) rows = [...rows].sort((a, b) => (ancKg(a, _ancOrd.k) - ancKg(b, _ancOrd.k)) * _ancOrd.d);
  const dt = iso => iso ? iso.split('-').reverse().join('/') : '';
  const num = (x, d) => `<td style="text-align:right">${ancFmt(x, d)}</td>`;
  tb.innerHTML = rows.slice(0, ANC_LIM_TELA).map(c => {
    const kgCel = k => { const v = ancKg(c, k), alto = k !== 'frete' && v > p75[k][ancFaixaDe(c.peso)]; return `<td style="text-align:right;${alto ? 'background:#fde2e2;color:#b42318;font-weight:600' : ''}">${v ? ancFmt(v) : ''}</td>`; };
    const marc = !_ancDesm.has(c.minuta);
    return `<tr${!marc ? ' style="opacity:.4;text-decoration:line-through"' : c.excl ? ' style="opacity:.55"' : ''}><td><input type="checkbox" ${marc ? 'checked' : ''} onchange="ancMarcar('${c.minuta}',this.checked)" title="Marcada entra nas contas; desmarcada fica de fora"></td><td>${cadEsc(c.minuta)}</td><td>${dt(c.data)}</td><td>${cadEsc(c.base)}</td><td class="t" title="${cadEsc(c.cliente)}">${cadEsc(c.cliente)}</td><td class="t" title="${cadEsc(c.servico)}">${cadEsc(c.servico)}</td><td class="t" title="${cadEsc(c.destino)}">${cadEsc(c.destino)}</td><td title="${cadEsc(c.zonas.join(', '))}">${cadEsc(ancZonaTexto(c))}</td>` +
      num(c.peso) + num(c.nf) + num(c.frete) + kgCel('frete') +
      ['coleta', 'entrega', 'transf'].map(k => num(c.custos[k]) + kgCel(k)).join('') +
      `<td style="text-align:right;color:${c.lucro < 0 ? '#dc2626' : '#16a34a'}">${ancFmt(c.lucro)}</td><td style="text-align:right">${ancPct(c.frete ? c.lucro / c.frete : 0)}</td></tr>`;
  }).join('');
  rod.textContent = `${_ancBase.length} CT-e ${_ancAba === 'fm' ? 'em frete mínimo' : 'na análise'}` + (_ancLista.length > _ancBase.length ? ` (${_ancLista.length - _ancBase.length} desmarcada(s) fora das contas)` : '') + (_ancLista.length > ANC_LIM_TELA ? ` (mostrando as primeiras ${ANC_LIM_TELA}; a exportação leva todas)` : '') +
    '. Custo/kg em vermelho = acima do P75 da própria faixa de peso.';
}

async function ancExportar() {
  if (!_ancLista.length) return;
  if (!window.XLSX) await mfCarregarScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
  const aoa = [['Minuta', 'Data', 'Base', 'Cliente', 'Serviço', 'Destino', 'Trecho(s)', 'Peso (kg)', 'Valor NF', 'Frete', 'Frete/kg',
    'Custo coleta', 'Coleta/kg', 'Custo entrega', 'Entrega/kg', 'Custo transferência', 'Transf./kg', 'Resp. coleta', 'Resp. entrega', 'Resp. transferência',
    'ICMS', 'Seguro', 'Outros', 'Impostos', 'Comissão', 'Lucro líquido', 'Margem', 'Na análise']];
  _ancLista.forEach(c => aoa.push([c.minuta, c.data, c.base, c.cliente, c.servico, c.destino, c.zonas.join('; '), c.peso, c.nf, c.frete, ancKg(c, 'frete'),
    c.custos.coleta, ancKg(c, 'coleta'), c.custos.entrega, ancKg(c, 'entrega'), c.custos.transf, ancKg(c, 'transf'), c.resp.coleta, c.resp.entrega, c.resp.transf,
    c.icms, c.custos.seguro, ancOutrosCusto(c), c.imposto, c.comis, c.lucro, c.frete ? c.lucro / c.frete : 0, _ancDesm.has(c.minuta) ? 'Não' : 'Sim']));
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), 'Analise de custo');
  window.XLSX.writeFile(wb, 'analise_custo.xlsx');
}
