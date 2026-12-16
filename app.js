(() => {
  'use strict';

  const SQLJS_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/';
  const CHAVE = 'dossie-sql:v1';
  const LIMITE_LINHAS = 200;
  const CASOS = window.CASOS;
  const PATENTES = [
    [0, 'Aprendiz'],
    [50, 'Auxiliar de perícia'],
    [300, 'Agente de investigação'],
    [800, 'Especialista em perícia'],
    [1200, 'Chefia de perícia'],
  ];

  const main = document.getElementById('conteudo');

  /* ── utilidades ─────────────────────────────────────────────── */

  function el(tag, props = {}, ...filhos) {
    const no = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on')) no.addEventListener(k.slice(2), v);
      else if (k === 'class') no.className = v;
      else no.setAttribute(k, v === true ? '' : v);
    }
    for (const f of filhos.flat()) {
      if (f === null || f === undefined || f === false) continue;
      no.append(f);
    }
    return no;
  }

  const numeroDe = (caso) => String(CASOS.indexOf(caso) + 1).padStart(2, '0');
  const nivelClasse = (nivel) => nivel.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  function normalizar(s) {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function hash(s) {
    let h = 0x811c9dc5;
    for (const c of s) {
      h ^= c.codePointAt(0);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }

  function respostaCerta(caso, texto) {
    const dada = normalizar(texto);
    if (caso.resposta) return dada === normalizar(caso.resposta);
    return hash(`${caso.id}:${dada}`) === caso.respostaHash;
  }

  /* ── progresso salvo no navegador ───────────────────────────── */

  let estado = carregar();

  function carregar() {
    try {
      const salvo = JSON.parse(localStorage.getItem(CHAVE));
      if (salvo && salvo.casos) return salvo;
    } catch { /* navegador sem armazenamento: o jogo segue sem salvar */ }
    return { aluno: '', turma: '', casos: {} };
  }

  function salvar() {
    try { localStorage.setItem(CHAVE, JSON.stringify(estado)); } catch { /* idem */ }
  }

  function dadosDo(caso) {
    estado.casos[caso.id] ||= { resolvido: false, xp: 0, tentativas: 0, dicas: 0, consultas: 0, consulta: null, notas: '' };
    return estado.casos[caso.id];
  }

  const totalXp = () => CASOS.reduce((s, c) => s + (estado.casos[c.id]?.xp || 0), 0);
  const resolvidos = () => CASOS.filter((c) => estado.casos[c.id]?.resolvido).length;
  const patente = (xp) => PATENTES.filter(([min]) => xp >= min).pop()[1];
  const xpDisponivel = (caso) => Math.round(caso.xp * (1 - 0.1 * (estado.casos[caso.id]?.dicas || 0)));

  /* ── motor SQL ──────────────────────────────────────────────── */

  const motor = typeof window.initSqlJs === 'function'
    ? window.initSqlJs({ locateFile: (arq) => SQLJS_BASE + arq })
    : Promise.reject(new Error('motor ausente'));
  motor.catch(() => {});

  const AVISO_MOTOR = 'Não foi possível carregar o motor SQL. Verifique a conexão com a internet e recarregue a página.';

  function criarBanco(SQL, tabelas) {
    const db = new SQL.Database();
    for (const t of tabelas) {
      db.run(`CREATE TABLE ${t.nome} (${t.colunas.join(', ')});`);
      const marcas = t.linhas[0].map(() => '?').join(',');
      const ins = db.prepare(`INSERT INTO ${t.nome} VALUES (${marcas})`);
      t.linhas.forEach((l) => ins.run(l));
      ins.free();
    }
    return db;
  }

  /* Executa um ou mais comandos e devolve um bloco de resultado por comando. */
  function executar(db, sql) {
    const blocos = [];
    for (const stmt of db.iterateStatements(sql)) {
      const colunas = stmt.getColumnNames();
      const linhas = [];
      let cortado = false;
      while (stmt.step()) {
        if (linhas.length === LIMITE_LINHAS) { cortado = true; break; }
        linhas.push(stmt.get());
      }
      /* O SQLite só atualiza a contagem em comandos que mexem em linhas. */
      const comando = stmt.getSQL().replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').trim();
      const contaLinhas = /^(insert|update|delete|replace)\b/i.test(comando);
      blocos.push({ colunas, linhas, cortado, alteradas: contaLinhas ? db.getRowsModified() : null });
    }
    return blocos;
  }

  function explicarErro(msg) {
    const regras = [
      [/no such table: (\S+)/, (m) => `A tabela "${m[1]}" não existe. Confira o nome na aba Tabelas.`],
      [/no such column: (.+)/, (m) => `A coluna "${m[1]}" não existe. Confira a aba Tabelas. Texto precisa estar entre aspas simples: 'assim'.`],
      [/ambiguous column name: (.+)/, (m) => `A coluna "${m[1]}" existe em mais de uma tabela. Escreva tabela.${m[1]}.`],
      [/near "(.*)": syntax error/, (m) => `Erro de sintaxe perto de "${m[1]}". Revise vírgulas, parênteses e a ordem: SELECT, FROM, JOIN, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT.`],
      [/incomplete input/, () => 'A consulta está incompleta. Falta fechar um parêntese ou terminar o comando.'],
      [/unrecognized token: "(.*)/, () => 'Há um símbolo que o banco não reconhece. Confira se todas as aspas foram fechadas.'],
      [/misuse of aggregate/, () => 'Funções como SUM e COUNT não funcionam no WHERE. Para filtrar grupos, use HAVING.'],
      [/no such function: (.+)/, (m) => `A função "${m[1]}" não existe no SQLite.`],
    ];
    for (const [re, texto] of regras) {
      const m = msg.match(re);
      if (m) return texto(m);
    }
    return 'O banco recusou a consulta.';
  }

  function tabelaHtml(colunas, linhas) {
    return el('div', { class: 'rolagem', tabindex: '0' },
      el('table', {},
        el('thead', {}, el('tr', {}, colunas.map((c) => el('th', { scope: 'col' }, c)))),
        el('tbody', {}, linhas.map((l) => el('tr', {}, l.map((v) =>
          v === null ? el('td', { class: 'nulo' }, 'NULL') : el('td', {}, String(v))))))));
  }

  function mostrarResultado(destino, db, sql) {
    destino.replaceChildren();
    if (!sql.trim()) {
      destino.append(el('p', { class: 'vazio' }, 'Escreva uma consulta antes de executar.'));
      return false;
    }
    try {
      const blocos = executar(db, sql);
      if (!blocos.length) destino.append(el('p', { class: 'vazio' }, 'Só há comentários. Escreva um comando SQL.'));
      for (const b of blocos) {
        if (!b.colunas.length) {
          destino.append(el('p', { class: 'contagem' },
            b.alteradas === null ? 'Comando executado.' : `Comando executado. Linhas alteradas: ${b.alteradas}.`));
          continue;
        }
        const n = b.linhas.length;
        const texto = n === 0 ? 'Nenhuma linha encontrada. Revise as condições do filtro.'
          : b.cortado ? `Mostrando as primeiras ${n} linhas.`
          : `${n} ${n === 1 ? 'linha' : 'linhas'}`;
        destino.append(el('p', { class: 'contagem' }, texto), tabelaHtml(b.colunas, b.linhas));
      }
      return true;
    } catch (e) {
      destino.append(el('div', { class: 'erro' },
        el('p', {}, explicarErro(e.message)),
        el('code', {}, e.message)));
      return false;
    }
  }

  /* ── editor com cores ───────────────────────────────────────── */

  const PALAVRAS = new Set(('select from where and or not in like between is null join inner left outer on as group by having order asc desc ' +
    'limit offset distinct count sum avg min max with union all insert into values update set delete create table drop exists case when then else end ' +
    'datetime date time').split(' '));

  function colorir(destino, sql) {
    const re = /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*'?)|(\b\d+(?:\.\d+)?\b)|([A-Za-zÀ-ÿ_][\wÀ-ÿ]*)/g;
    const partes = [];
    let fim = 0;
    for (const m of sql.matchAll(re)) {
      partes.push(sql.slice(fim, m.index));
      const classe = m[1] ? 'c-com' : m[2] ? 'c-txt' : m[3] ? 'c-num' : PALAVRAS.has(m[4].toLowerCase()) ? 'c-kw' : null;
      partes.push(classe ? el('span', { class: classe }, m[0]) : m[0]);
      fim = m.index + m[0].length;
    }
    partes.push(sql.slice(fim), '\n');
    destino.replaceChildren(...partes);
  }

  function criarEditor({ valor, rotulo, aoMudar, aoExecutar }) {
    const fundo = el('pre', { class: 'editor-cores', 'aria-hidden': 'true' });
    const area = el('textarea', {
      class: 'editor-texto', 'aria-label': rotulo, spellcheck: 'false',
      autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
    });
    const definir = (v) => { area.value = v; colorir(fundo, v); aoMudar?.(v); };
    area.value = valor;
    colorir(fundo, valor);
    area.addEventListener('input', () => { colorir(fundo, area.value); aoMudar?.(area.value); });
    area.addEventListener('scroll', () => { fundo.scrollTop = area.scrollTop; fundo.scrollLeft = area.scrollLeft; });
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); aoExecutar(); }
    });
    return {
      no: el('div', { class: 'editor' }, fundo, area),
      definir,
      /* Se houver trecho selecionado, executa só ele. */
      sql: () => area.value.slice(area.selectionStart, area.selectionEnd).trim() || area.value,
      focar: () => area.focus(),
    };
  }

  /* ── página inicial ─────────────────────────────────────────── */

  const AQUECIMENTO = {
    nome: 'equipe',
    colunas: ['nome TEXT', 'setor TEXT', 'turno TEXT'],
    linhas: [
      ['Marina Alencar', 'Solda', 'Manhã'],
      ['Jonas Ferreira', 'Usinagem', 'Noite'],
      ['Tainá Ribas', 'Elétrica', 'Tarde'],
      ['Vitor Camargo', 'Solda', 'Noite'],
      ['Rosa Meireles', 'Qualidade', 'Manhã'],
    ],
  };

  function paginaInicial() {
    const saida = el('div', { class: 'resultado', 'aria-live': 'polite' },
      el('p', { class: 'vazio' }, 'Pressione o botão para ver quem estava no turno da noite.'));
    let db = null;
    const rodar = async () => {
      try { db ||= criarBanco(await motor, [AQUECIMENTO]); }
      catch { saida.replaceChildren(el('p', { class: 'erro' }, AVISO_MOTOR)); return; }
      mostrarResultado(saida, db, editor.sql());
    };
    const editor = criarEditor({
      valor: "SELECT nome, setor\nFROM equipe\nWHERE turno = 'Noite';",
      rotulo: 'Consulta de aquecimento',
      aoExecutar: rodar,
    });

    const proximo = CASOS.find((c) => !estado.casos[c.id]?.resolvido);

    return [
      el('section', { class: 'abertura' },
        el('div', { class: 'abertura-texto' },
          el('h1', {}, 'O culpado está no banco de dados'),
          el('p', {}, 'Sumiu uma ferramenta, pararam uma prensa, vazou um projeto. Investigue cada caso escrevendo consultas SQL de verdade, direto no navegador.'),
          el('p', {}, proximo
            ? el('a', { class: 'botao', href: `#/caso/${proximo.id}` },
              resolvidos() ? `Continuar no caso ${numeroDe(proximo)}` : 'Abrir o primeiro caso')
            : el('a', { class: 'botao', href: '#/progresso' }, 'Ver meu relatório'))),
        el('div', { class: 'pasta aquecimento' },
          el('h2', { class: 'orelha' }, 'Aquecimento'),
          el('div', { class: 'pasta-corpo' },
            editor.no,
            el('div', { class: 'barra' }, el('button', { class: 'botao', type: 'button', onclick: rodar }, 'Executar consulta')),
            saida))),
      el('section', { class: 'trilha' },
        el('h2', {}, 'A trilha de casos'),
        el('p', {}, 'Os primeiros casos treinam os comandos básicos e os seguintes trazem comandos novos. Faça na ordem.'),
        el('ol', {}, CASOS.map((c) => el('li', {},
          el('a', { href: `#/caso/${c.id}` },
            el('span', { class: 'trilha-num' }, numeroDe(c)),
            el('span', { class: 'trilha-titulo' }, c.titulo),
            el('span', { class: 'trilha-sql' }, c.conceitos.join(', ')),
            estado.casos[c.id]?.resolvido ? el('span', { class: 'selo' }, 'Resolvido') : null))))),
    ];
  }

  /* ── lista de casos ─────────────────────────────────────────── */

  function paginaCasos() {
    const niveis = [...new Set(CASOS.map((c) => c.nivel))];
    return [
      el('div', { class: 'titulo-pagina' },
        el('h1', {}, 'Arquivo de casos'),
        el('p', {}, `${resolvidos()} de ${CASOS.length} resolvidos, ${totalXp()} XP, patente: ${patente(totalXp())}.`)),
      el('div', { class: 'niveis' }, niveis.map((nivel) =>
        el('section', { class: `nivel ${nivelClasse(nivel)}` },
          el('h2', {}, nivel),
          CASOS.filter((c) => c.nivel === nivel).map((c) => {
            const d = estado.casos[c.id];
            return el('a', { class: 'pasta ficha', href: `#/caso/${c.id}` },
              el('span', { class: 'orelha' }, `Caso ${numeroDe(c)}`),
              el('div', { class: 'pasta-corpo' },
                el('h3', {}, c.titulo),
                el('span', { class: 'ficha-resumo' }, c.resumo),
                el('span', { class: 'etiquetas' }, c.conceitos.map((x) => el('code', {}, x))),
                el('span', { class: 'ficha-xp' }, d?.resolvido ? `${d.xp} XP conquistados` : `Vale ${c.xp} XP`),
                d?.resolvido ? el('span', { class: 'carimbo' }, 'Resolvido') : null));
          })))),
    ];
  }

  /* ── página de um caso ──────────────────────────────────────── */

  let preferenciaLado = true;

  function paginaCaso(caso) {
    const d = dadosDo(caso);
    let db = null;
    let aba = 'briefing';
    const larga = window.matchMedia('(min-width: 960px)');

    const saida = el('div', { class: 'resultado', 'aria-live': 'polite' },
      el('p', { class: 'vazio' }, 'Os resultados aparecem aqui.'));

    const rodar = async () => {
      if (!db) {
        try { db = criarBanco(await motor, caso.tabelas); }
        catch { saida.replaceChildren(el('p', { class: 'erro' }, AVISO_MOTOR)); return; }
      }
      d.consultas += 1;
      if (mostrarResultado(saida, db, editor.sql())) d.ultimaValida = editor.sql();
      salvar();
    };

    const editor = criarEditor({
      valor: d.consulta ?? caso.consultaInicial,
      rotulo: 'Sua consulta SQL',
      aoMudar: (v) => { d.consulta = v; salvar(); },
      aoExecutar: rodar,
    });

    const bancada = el('section', { class: 'bancada', 'aria-label': 'Consulta' },
      editor.no,
      el('div', { class: 'barra' },
        el('button', { class: 'botao', type: 'button', onclick: rodar }, 'Executar consulta'),
        el('span', { class: 'atalho' }, 'Ctrl + Enter'),
        el('button', {
          class: 'botao-leve', type: 'button',
          onclick: () => {
            db?.close(); db = null;
            saida.replaceChildren(el('p', { class: 'vazio' }, 'Tabelas restauradas ao estado original.'));
          },
        }, 'Restaurar tabelas')),
      saida);

    /* conteúdo das abas */
    const paineis = {
      briefing: () => [
        caso.briefing.map((p) => el('p', {}, p)),
        el('h3', {}, 'Objetivos'),
        el('ol', {}, caso.objetivos.map((o) => el('li', {}, o))),
      ],
      tabelas: () => [
        el('p', {}, 'Clique em "Ver amostra" para consultar as primeiras linhas.'),
        caso.tabelas.map((t) => el('div', { class: 'esquema' },
          el('div', { class: 'esquema-topo' },
            el('h3', {}, t.nome),
            el('button', {
              class: 'botao-leve', type: 'button',
              onclick: () => {
                editor.definir(`SELECT * FROM ${t.nome} LIMIT 5;`);
                if (!lado()) abrir('consulta');
                rodar();
              },
            }, 'Ver amostra')),
          el('ul', {}, t.colunas.map((col) => {
            const [nome, tipo] = col.split(' ');
            const ref = col.match(/REFERENCES (\w+)\((\w+)\)/);
            return el('li', {},
              el('code', {}, nome),
              el('span', {}, tipo.toLowerCase()),
              col.includes('PRIMARY KEY') ? el('span', { class: 'chave' }, 'chave primária') : null,
              ref ? el('span', { class: 'chave' }, `liga com ${ref[1]}.${ref[2]}`) : null);
          })))),
      ],
      anotacoes: () => {
        const area = el('textarea', { class: 'notas', 'aria-label': 'Anotações do caso', placeholder: 'Suspeitos, ids, horários…' });
        area.value = d.notas;
        area.addEventListener('input', () => { d.notas = area.value; salvar(); });
        return [area, el('p', { class: 'miudo' }, 'Salvas neste computador.')];
      },
      dicas: () => {
        const usadas = caso.dicas.slice(0, d.dicas);
        const restam = caso.dicas.length - d.dicas;
        return [
          el('p', {}, d.resolvido
            ? 'Caso encerrado: as dicas não alteram mais o seu XP.'
            : `Cada dica aberta tira 10% do XP. Agora o caso vale ${xpDisponivel(caso)} XP.`),
          usadas.length ? el('ol', { class: 'dicas' }, usadas.map((t) => el('li', {}, t))) : null,
          restam > 0
            ? el('button', { class: 'botao-leve', type: 'button', onclick: () => { d.dicas += 1; salvar(); desenhar(); } },
              `Abrir dica ${d.dicas + 1} de ${caso.dicas.length}`)
            : el('p', { class: 'miudo' }, 'Todas as dicas foram abertas.'),
        ];
      },
      resposta: () => {
        if (d.resolvido) return [encerrado(false)];
        const aviso = el('p', { class: 'erro', role: 'alert', hidden: true });
        const campo = el('input', { type: 'text', id: 'resposta', autocomplete: 'off', required: true });
        return [
          el('form', {
            onsubmit: (e) => {
              e.preventDefault();
              if (!campo.value.trim()) return;
              d.tentativas += 1;
              if (respostaCerta(caso, campo.value)) {
                d.resolvido = true;
                d.xp = xpDisponivel(caso);
                d.data = new Date().toISOString();
                d.consultaFinal = d.ultimaValida || '';
                salvar();
                painel.replaceChildren(encerrado(true));
              } else {
                salvar();
                aviso.hidden = false;
                aviso.textContent = `"${campo.value.trim()}" não é quem procuramos. Confira se a pessoa atende a todas as pistas. Tentativas: ${d.tentativas}.`;
              }
            },
          },
          el('label', { for: 'resposta' }, caso.pergunta),
          el('div', { class: 'barra' }, campo, el('button', { class: 'botao', type: 'submit' }, 'Acusar')),
          el('p', { class: 'miudo' }, 'Escreva o nome completo, como aparece na tabela.')),
          aviso,
        ];
      },
    };

    function encerrado(animar) {
      const prox = CASOS[CASOS.indexOf(caso) + 1];
      return el('div', { class: 'encerrado', role: 'status' },
        el('span', { class: `carimbo grande${animar ? ' bater' : ''}` }, 'Caso encerrado'),
        el('p', {}, caso.desfecho),
        el('p', {}, el('strong', {}, `Você ganhou ${d.xp} XP.`), ` Patente atual: ${patente(totalXp())}.`),
        el('p', {}, prox
          ? el('a', { class: 'botao', href: `#/caso/${prox.id}` }, `Ir para o caso ${numeroDe(prox)}`)
          : el('a', { class: 'botao', href: '#/progresso' }, 'Ver meu relatório')));
    }

    const nomes = { briefing: 'Briefing', consulta: 'Consulta', tabelas: 'Tabelas', anotacoes: 'Anotações', dicas: 'Dicas', resposta: 'Resposta' };
    const listaAbas = el('div', { class: 'abas', role: 'tablist', 'aria-label': 'Partes do caso' });
    const painel = el('div', { class: 'pasta-corpo', role: 'tabpanel', id: 'painel' });
    const dossie = el('section', { class: 'dossie' }, listaAbas, painel);
    const mesa = el('div', { class: 'mesa' }, dossie, bancada);
    const alternar = el('button', {
      class: 'botao-leve alternar', type: 'button',
      onclick: () => { preferenciaLado = !preferenciaLado; desenhar(); },
    });

    const lado = () => preferenciaLado && larga.matches;

    function abrir(nova) { aba = nova; desenhar(); }

    function desenhar() {
      const juntos = lado();
      if (juntos && aba === 'consulta') aba = 'briefing';
      const ids = Object.keys(nomes).filter((k) => !(juntos && k === 'consulta'));
      mesa.classList.toggle('lado', juntos);
      alternar.textContent = juntos ? 'Ver uma parte por vez' : 'Ver lado a lado';
      listaAbas.replaceChildren(...ids.map((id) => el('button', {
        type: 'button', role: 'tab', id: `aba-${id}`, 'aria-controls': 'painel',
        'aria-selected': String(id === aba), tabindex: id === aba ? '0' : '-1',
        onclick: () => abrir(id),
        onkeydown: (e) => {
          const passo = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
          if (!passo) return;
          abrir(ids[(ids.indexOf(id) + passo + ids.length) % ids.length]);
          document.getElementById(`aba-${aba}`).focus();
        },
      }, nomes[id])));
      painel.setAttribute('aria-labelledby', `aba-${aba}`);
      const soConsulta = aba === 'consulta';
      painel.hidden = soConsulta;
      bancada.hidden = !juntos && !soConsulta;
      painel.replaceChildren();
      if (!soConsulta) painel.append(...paineis[aba]().flat().filter(Boolean));
    }

    larga.addEventListener('change', desenhar);
    aoSair = () => { larga.removeEventListener('change', desenhar); db?.close(); };
    desenhar();

    return [
      el('div', { class: 'caso-topo' },
        el('a', { href: '#/casos' }, 'Voltar aos casos'),
        el('h1', {}, caso.titulo),
        el('p', {}, `Caso ${numeroDe(caso)}, nível ${caso.nivel.toLowerCase()}, ${caso.xp} XP`),
        alternar),
      mesa,
    ];
  }

  /* ── guia de SQL ────────────────────────────────────────────── */

  const GUIA = [
    ['Escolher colunas', 'SELECT diz o que mostrar e FROM diz de onde. O asterisco traz todas as colunas.', 'SELECT nome, preco\nFROM pecas;'],
    ['Filtrar linhas', 'WHERE mantém só o que atende à condição. Texto e datas vão entre aspas simples.', "SELECT * FROM pecas\nWHERE preco > 50 AND material = 'Aço';"],
    ['Várias opções', 'OR aceita uma condição ou outra; IN compara com uma lista; BETWEEN testa uma faixa, incluindo as pontas.', "SELECT * FROM pecas\nWHERE material IN ('Aço', 'Latão')\n  AND preco BETWEEN 10 AND 90;"],
    ['Procurar um pedaço de texto', 'LIKE usa % para qualquer sequência e _ para um único caractere.', "SELECT * FROM pecas\nWHERE codigo LIKE 'EN-%';"],
    ['Valores vazios', 'Campo sem valor é NULL. Use IS NULL ou IS NOT NULL.', 'SELECT * FROM pedidos\nWHERE entregue_em IS NULL;'],
    ['Ordenar e limitar', 'ORDER BY ordena (DESC inverte). LIMIT corta o número de linhas.', 'SELECT * FROM pecas\nORDER BY preco DESC\nLIMIT 3;'],
    ['Juntar tabelas', 'JOIN une linhas relacionadas. ON diz qual coluna liga uma tabela à outra.', 'SELECT pedidos.id, pecas.nome\nFROM pedidos\nJOIN pecas ON pecas.id = pedidos.peca_id;'],
    ['Achar o que não tem par', 'LEFT JOIN mantém todas as linhas da esquerda. Sem par, as colunas da direita ficam NULL.', 'SELECT pecas.nome\nFROM pecas\nLEFT JOIN pedidos ON pedidos.peca_id = pecas.id\nWHERE pedidos.id IS NULL;'],
    ['Resumir em grupos', 'GROUP BY cria um grupo por valor. COUNT, SUM, AVG, MIN e MAX calculam por grupo. HAVING filtra os grupos.', 'SELECT peca_id, SUM(quantidade) AS total\nFROM pedidos\nGROUP BY peca_id\nHAVING SUM(quantidade) > 100;'],
    ['Consulta dentro de consulta', 'Uma subconsulta calcula um valor ou uma lista que a consulta de fora usa.', 'SELECT nome FROM pecas\nWHERE preco > (SELECT AVG(preco) FROM pecas);'],
    ['Dividir em etapas', 'WITH dá nome a um resultado intermediário para você consultar em seguida.', 'WITH caras AS (\n  SELECT id, nome FROM pecas WHERE preco > 100\n)\nSELECT caras.nome, pedidos.quantidade\nFROM caras\nJOIN pedidos ON pedidos.peca_id = caras.id;'],
  ];

  function paginaGuia() {
    return [
      el('div', { class: 'titulo-pagina' },
        el('h1', {}, 'Guia de SQL'),
        el('p', {}, 'Os exemplos usam tabelas imaginárias de peças e pedidos. O jogo roda SQLite: em MySQL quase tudo é igual; no SQL Server, LIMIT vira TOP.')),
      el('div', { class: 'guia' }, GUIA.map(([titulo, texto, codigo]) => {
        const pre = el('pre', {});
        colorir(pre, codigo);
        return el('section', {}, el('div', {}, el('h2', {}, titulo), el('p', {}, texto)), pre);
      })),
    ];
  }

  /* ── progresso e relatório ──────────────────────────────────── */

  function paginaProgresso() {
    const campo = (chave, rotulo) => {
      const input = el('input', { type: 'text', id: chave, autocomplete: 'off' });
      input.value = estado[chave];
      input.addEventListener('input', () => { estado[chave] = input.value; salvar(); });
      return el('div', {}, el('label', { for: chave }, rotulo), input);
    };

    const confirmar = el('div', { class: 'confirmar', hidden: true },
      el('p', {}, 'Isso apaga nome, XP, anotações e consultas salvas neste navegador. Não há como desfazer.'),
      el('div', { class: 'barra' },
        el('button', {
          class: 'botao perigo', type: 'button',
          onclick: () => { estado = { aluno: '', turma: '', casos: {} }; salvar(); mostrar(); },
        }, 'Apagar tudo'),
        el('button', { class: 'botao-leve', type: 'button', onclick: () => { confirmar.hidden = true; } }, 'Manter meu progresso')));

    const dataBr = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-BR') : '');
    const feitas = CASOS.filter((c) => estado.casos[c.id]?.consultaFinal);

    return [
      el('div', { class: 'titulo-pagina' },
        el('h1', {}, 'Meu progresso'),
        el('p', {}, `Patente: ${patente(totalXp())}. ${totalXp()} XP, ${resolvidos()} de ${CASOS.length} casos resolvidos.`)),
      el('div', { class: 'identificacao' }, campo('aluno', 'Seu nome'), campo('turma', 'Turma')),
      el('div', { class: 'rolagem', tabindex: '0' },
        el('table', {},
          el('thead', {}, el('tr', {}, ['Caso', 'Situação', 'XP', 'Consultas', 'Tentativas', 'Dicas', 'Data'].map((c) => el('th', { scope: 'col' }, c)))),
          el('tbody', {}, CASOS.map((c) => {
            const d = estado.casos[c.id] || {};
            return el('tr', {},
              el('td', {}, el('a', { href: `#/caso/${c.id}` }, `${numeroDe(c)}. ${c.titulo}`)),
              el('td', {}, d.resolvido ? 'Resolvido' : d.consultas ? 'Em andamento' : 'Não iniciado'),
              el('td', {}, String(d.xp || 0)),
              el('td', {}, String(d.consultas || 0)),
              el('td', {}, String(d.tentativas || 0)),
              el('td', {}, String(d.dicas || 0)),
              el('td', {}, dataBr(d.data)));
          })))),
      feitas.length ? el('section', { class: 'finais' },
        el('h2', {}, 'Última consulta antes de acertar'),
        feitas.map((c) => {
          const pre = el('pre', {});
          colorir(pre, estado.casos[c.id].consultaFinal);
          return el('div', {}, el('h3', {}, `${numeroDe(c)}. ${c.titulo}`), pre);
        })) : null,
      el('div', { class: 'barra acoes' },
        el('button', { class: 'botao', type: 'button', onclick: () => window.print() }, 'Imprimir ou salvar em PDF'),
        el('button', { class: 'botao-leve', type: 'button', onclick: () => { confirmar.hidden = false; } }, 'Apagar progresso deste computador')),
      confirmar,
    ];
  }

  /* ── navegação ──────────────────────────────────────────────── */

  let aoSair = null;

  function mostrar() {
    aoSair?.();
    aoSair = null;
    const [, rota = '', id] = location.hash.split('/');
    const caso = rota === 'caso' ? CASOS.find((c) => c.id === id) : null;
    const paginas = { casos: paginaCasos, guia: paginaGuia, progresso: paginaProgresso };
    const nos = caso ? paginaCaso(caso) : (paginas[rota] || paginaInicial)();

    main.className = caso ? 'pagina-caso' : '';
    main.replaceChildren(...nos.filter(Boolean));
    document.title = caso ? `${caso.titulo} | Dossiê SQL` : 'Dossiê SQL';
    document.querySelectorAll('[data-nav]').forEach((a) => {
      const atual = a.dataset.nav === rota || (rota === 'caso' && a.dataset.nav === 'casos');
      if (atual) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
  }

  document.getElementById('rodape').textContent = window.CONFIG?.rodape || '';
  document.querySelector('.pular').addEventListener('click', (e) => { e.preventDefault(); main.focus(); });
  window.addEventListener('hashchange', mostrar);
  mostrar();
})();
