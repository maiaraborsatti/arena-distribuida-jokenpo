// CONEXÃO
// RECONEXÃO: cada guia tem um token. O sessionStorage sobrevive ao F5,
// mas é apagado quando a guia é fechada.
// (crypto.randomUUID não funciona em http://IP, por isso getRandomValues)
let token = sessionStorage.getItem("token");
if (!token) {
    token = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join("-");
    sessionStorage.setItem("token", token);
}

// auth como função: é reavaliada a cada (re)conexão
const socket = io({
    auth: (enviar) => enviar({ token, naSala: Boolean(history.state?.emSala) })
});

// Detecta quando a página é descarregada (F5, fechar a guia, trocar de site).
// O servidor espera alguns segundos antes de considerar que a pessoa saiu.
window.addEventListener("pagehide", () => {
    socket.disconnect();
});
// Detecta quando a página é restaurada pelo histórico do navegador.
window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
        window.location.reload();
    }
});

// ELEMENTOS DO DOM
const telaLobby = document.getElementById("lobby");
const telaSala = document.getElementById("sala");
const cronometroEl = document.getElementById("cronometro");

const tipoJogador = document.getElementById("tipoJogador");
const statusPartida = document.getElementById("statusPartida");
const placarEl = document.getElementById("placar");
const resultadoEl = document.getElementById("resultado");
const log = document.getElementById("log");
const loglobby = document.getElementById("loglobby");
const botaoRevanche = document.getElementById("revanche");
const listaSalasEl = document.getElementById("listaSalas");

// NOVO: elementos adicionados no index.html
const placarSessaoEl = document.getElementById("placarSessao");           // RF08: placar da sessão em linha própria
const conviteEl = document.getElementById("convite");                     // FILA: caixa "Quer entrar?"
const conviteCronometroEl = document.getElementById("conviteCronometro"); // FILA: contagem do convite
const botaoAceitarVaga = document.getElementById("aceitarVaga");
const botaoRecusarVaga = document.getElementById("recusarVaga");

const botoesJogada = {
    pedra: document.getElementById("pedra"),
    papel: document.getElementById("papel"),
    tesoura: document.getElementById("tesoura")
};

// CONSTANTES
const NOMES = { jogador1: "Jogador 1", jogador2: "Jogador 2" };
const EMOJIS = { pedra: "✊", papel: "✋", tesoura: "✌️" };
const MAX_LINHAS_LOG = 50;

const TEXTOS_STATUS = {
    AGUARDANDO_OPONENTE: "Aguardando outro jogador...",
    CARREGANDO_PARTIDA: "Partida começando...",
    EM_ANDAMENTO: "Partida em andamento!",
    ENCERRADA: "Partida encerrada"
};

// ESTADO
// Única fonte de verdade da interface. Guarda dados crus
// (não textos prontos): o texto é montado na renderização.
const estado = {
    emSala: false,
    codigo: null,
    papel: null,                         // "jogador1" | "jogador2" | "espectador"
    status: "AGUARDANDO_OPONENTE",
    rodada: 1,
    placar: { jogador1: 0, jogador2: 0 },

    // RF08: vitórias de PARTIDAS acumuladas na sessão (sobrevive às revanches).
    placarSessao: { jogador1: 0, jogador2: 0 },

    // REVANCHE: quem já aceitou a revanche (os dois precisam aceitar).
    revanche: { jogador1: false, jogador2: false },

    // FILA: convite para o espectador ocupar uma vaga de jogador.
    convite: false,
    fimConvite: null,
    salas: [],
    jaJoguei: false,
    jogadaEscolhida: null,               // "pedra" | "papel" | "tesoura" | null
    ultimaRodada: null,                  // { rodada, jogadas, resultado, placar }
    vencedor: null,                      // "jogador1" | "jogador2" | null
    logs: [],
    erroLobby: "",
    fimCronometro: null,

    // REVELAÇÃO (NOVO): true na pausa entre a última jogada e o resultado da rodada
    revelando: false,

    // RECONEXÃO
    pausada: false,                      // esperando um jogador voltar
    aviso: ""                            // problema na minha conexão
};

function souJogador() {
    return estado.papel === "jogador1" || estado.papel === "jogador2";
}

function registrarLog(mensagem) {
    estado.logs.push(mensagem);
    while (estado.logs.length > MAX_LINHAS_LOG) {
        estado.logs.shift();
    }
}

// TEXTOS (funções puras: leem dados e devolvem string)
function textoStatus() {
    // RECONEXÃO
    if (estado.aviso) return estado.aviso;
    if (estado.pausada) return "Partida pausada: aguardando o jogador voltar...";

    // REVELAÇÃO (NOVO): durante a pausa antes do resultado
    if (estado.revelando) return "Revelando o resultado...";

    if (estado.status === "CARREGANDO_PARTIDA" && estado.ultimaRodada) {
    return `Rodada ${estado.rodada} começando...`;
}

    if (estado.status === "EM_ANDAMENTO" && souJogador()) {
        return estado.jaJoguei ? "Aguardando o adversário jogar..." : "Faça sua jogada!";
    }
    return TEXTOS_STATUS[estado.status] || estado.status;
}

function textoRodada({ jogadas, resultado }) {
    // const confronto = `${EMOJIS[jogadas.jogador1]} x ${EMOJIS[jogadas.jogador2]}`;
    const jogada1 =
        jogadas.jogador1
            ? EMOJIS[jogadas.jogador1]
            : "⏰";

    const jogada2 =
        jogadas.jogador2
            ? EMOJIS[jogadas.jogador2]
            : "⏰";

    const confronto =
        `${jogada1} x ${jogada2}`;
    if (resultado === "empate") return `${confronto} — Empate! Jogue de novo.`;
    if (souJogador()) {
        return resultado === estado.papel
            ? `${confronto} — Você venceu a rodada!`
            : `${confronto} — Você perdeu a rodada.`;
    }
    return `${confronto} — ${NOMES[resultado]} venceu a rodada.`; // espectador
}

function textoFimPartida() {
    if (souJogador()) {
        return estado.vencedor === estado.papel
            ? "🏆 Você venceu a partida!"
            : "Você perdeu a partida.";
    }
    return `${NOMES[estado.vencedor]} venceu a partida!`;
}

function textoResultado() {
    const partes = [];
    if (estado.ultimaRodada) partes.push(textoRodada(estado.ultimaRodada));
    if (estado.vencedor) partes.push(textoFimPartida());
    return partes.join("\n");
}

// RENDERIZAÇÃO
// Só lê o estado e atualiza o DOM. Não altera estado e não emite eventos.

function atualizarCronometro() {
    if (!estado.emSala || estado.fimCronometro === null) {
        cronometroEl.textContent = "";
        return;
    }
    // Date.now() = horário atual em milissegundos
    const restante = Math.max(0, Math.ceil((estado.fimCronometro - Date.now()) / 1000));
    cronometroEl.textContent = `⏱️ ${restante}s`;
}

// FILA (NOVO): contagem regressiva do convite de vaga (mesma ideia do cronômetro)
function atualizarCronometroConvite() {
    if (!estado.convite || estado.fimConvite === null) {
        conviteCronometroEl.textContent = "";
        return;
    }
    const restante = Math.max(0, Math.ceil((estado.fimConvite - Date.now()) / 1000));
    conviteCronometroEl.textContent = `⏱️ ${restante}s`;
}

// FILA: o intervalo agora atualiza os dois cronômetros
setInterval(() => {
    atualizarCronometro();
    atualizarCronometroConvite();
}, 250); // roda 4 vezes por segundo

function renderizar() {
    // Telas
    telaLobby.classList.toggle("hidden", estado.emSala);
    telaSala.classList.toggle("hidden", !estado.emSala);
    loglobby.textContent = estado.erroLobby;

    // Lista de salas do lobby
    if (estado.salas.length === 0) {
        const vazio = document.createElement("li");
        vazio.textContent = "Nenhuma sala disponível. Crie a primeira!";
        listaSalasEl.replaceChildren(vazio);
    } else {
        listaSalasEl.replaceChildren(...estado.salas.map((sala) => {
            const item = document.createElement("li");
            const botao = document.createElement("button");
            botao.textContent =
                `Sala ${sala.codigo} — ${sala.jogadores}/2 jogadores, ${sala.espectadores} espectador(es)`;
            botao.addEventListener("click", () => {
                estado.erroLobby = "";
                socket.emit("entrar_sala", { codigo: sala.codigo });
            });
            item.appendChild(botao);
            return item;
        }));
    }

    if (!estado.emSala) return;

    // Cabeçalho da sala
    tipoJogador.textContent = estado.papel === "espectador" ? "Espectador" : NOMES[estado.papel];
    document.getElementById("idSala").textContent = estado.codigo;
    statusPartida.textContent = textoStatus();

    placarEl.textContent =
        `Rodada ${estado.rodada} — Jogador 1: ${estado.placar.jogador1} | Jogador 2: ${estado.placar.jogador2}`;

    // RF08 (mudou): o placar da sessão agora tem uma linha própria (#placarSessao no index.html)
    placarSessaoEl.textContent = `J1: ${estado.placarSessao.jogador1} x J2: ${estado.placarSessao.jogador2}`;

    resultadoEl.textContent = textoResultado();

    atualizarCronometro();

    // FILA (NOVO): a caixa "Quer entrar?" só aparece para o espectador convidado
    conviteEl.classList.toggle("hidden", !(estado.papel === "espectador" && estado.convite));
    atualizarCronometroConvite();

    // Botões de jogada
    const podeJogar = souJogador() && estado.status === "EM_ANDAMENTO" && !estado.jaJoguei &&
        !estado.pausada && !estado.aviso;
    Object.entries(botoesJogada).forEach(([nome, botao]) => {
        botao.disabled = !podeJogar;
        botao.classList.toggle("selecionado", estado.jogadaEscolhida === nome);
    });

    // REVANCHE (os dois jogadores precisam aceitar):
    // antes era só "botaoRevanche.classList.toggle(...)". Agora o botão também
    // muda de texto e fica desabilitado depois que EU já aceitei.
    const revancheAtiva = souJogador() && estado.status === "ENCERRADA";
    botaoRevanche.classList.toggle("hidden", !revancheAtiva);

    if (revancheAtiva) {
        const adversario = estado.papel === "jogador1" ? "jogador2" : "jogador1";
        const euAceitei = estado.revanche[estado.papel];
        const adversarioAceitou = estado.revanche[adversario];

        botaoRevanche.disabled = euAceitei || Boolean(estado.aviso);
        botaoRevanche.textContent = euAceitei
            ? "Aguardando o adversário..."
            : adversarioAceitou
                ? "Aceitar revanche (o adversário já quer)"
                : "Pedir revanche";
    }

    // Log
    log.replaceChildren(...estado.logs.map((mensagem) => {
        const linha = document.createElement("p");
        linha.textContent = mensagem;
        return linha;
    }));
    log.scrollTop = log.scrollHeight;
}

// HANDLERS DOS EVENTOS DO SOCKET.IO
// Cada handler só altera o estado. A renderização roda depois.
const handlers = {
    // RF08 / REVANCHE: agora também recebe o placarSessao e zera os aceites.
    sala_entrada({ codigo, papel, status, rodada, placar, placarSessao, revanche,
                   ultimaRodada, vencedor, jogada, tempoRestante, revelando, pausada }) {
        // Cria uma entrada no histórico: assim a seta "voltar" significa "sair da sala"
        if (!history.state?.emSala) history.pushState({ emSala: true }, "");

        Object.assign(estado, {
            emSala: true,
            codigo,
            papel,
            status,
            rodada,
            placar,
            placarSessao: placarSessao || { jogador1: 0, jogador2: 0 },   // RF08
            revanche,                                                     // REVANCHE
            convite: false,                                               // FILA: ao virar jogador, o convite some
            fimConvite: null,
            jaJoguei: Boolean(jogada),
            jogadaEscolhida: jogada,
            ultimaRodada,
            vencedor,
            erroLobby: "",
            fimCronometro: tempoRestante === null ? null : Date.now() + tempoRestante,
            revelando,                                                    // REVELAÇÃO (NOVO)
            pausada,
            aviso: ""
        });
    },

    // RECONEXÃO
    partida_pausada() {
        estado.pausada = true;
        estado.revelando = false;
        estado.fimCronometro = null;
    },

    sessao_expirada() {
        history.replaceState(null, "");
        voltarAoLobby();
        estado.erroLobby = "Sua sessão na sala expirou.";
    },

    connect() {
        estado.aviso = "";
    },

    disconnect(motivo) {
        estado.fimCronometro = null;
        estado.aviso = motivo === "io server disconnect"
            ? "Esta sessão foi aberta em outra guia."
            : "Conexão perdida. Reconectando...";
    },

    lista_salas(salas) {
        estado.salas = salas;
    },

    status_partida({ status }) {
        const anterior = estado.status;
        estado.status = status;
        estado.revelando = false;   // REVELAÇÃO (NOVO): qualquer mudança de status encerra a pausa
        estado.pausada = false;     // RECONEXÃO: se continuar pausada, o servidor avisa em seguida

        if (status === "AGUARDANDO_OPONENTE" ||
            (anterior === "ENCERRADA" && status !== "ENCERRADA")) {
            estado.ultimaRodada = null;
            estado.vencedor = null;
            estado.jogadaEscolhida = null;
        }

        if (status !== "EM_ANDAMENTO") estado.jaJoguei = false;
        if (anterior === "ENCERRADA" && status === "EM_ANDAMENTO") estado.jaJoguei = false;
        if (status !== "EM_ANDAMENTO") estado.fimCronometro = null;

        // REVANCHE: quando a partida sai do estado ENCERRADA (nova partida
        // começou, ou alguém saiu), os aceites de revanche são zerados.
        if (status !== "ENCERRADA") {
            estado.revanche = { jogador1: false, jogador2: false };
        }
    },

    // RF08: o evento "placar" agora traz também o placar da sessão.
    placar({ rodada, placar, placarSessao }) {
        estado.rodada = rodada;
        estado.placar = placar;
        if (placarSessao) estado.placarSessao = placarSessao;
    },

    // REVANCHE: evento novo. O servidor avisa quem já aceitou a revanche.
    revanche_status(dados) {
        estado.revanche = dados;   // { jogador1: bool, jogador2: bool }
    },

    // FILA (NOVO): o servidor convidou este espectador para ocupar a vaga.
    convite_vaga({ duracao }) {
        estado.convite = true;
        estado.fimConvite = Date.now() + duracao;
    },

    // FILA (NOVO): o convite acabou (respondeu, tempo esgotado ou vaga ocupada).
    convite_encerrado() {
        estado.convite = false;
        estado.fimConvite = null;
    },

    cronometro_iniciado({ duracao }) {
        estado.fimCronometro = Date.now() + duracao;
    },

    jogada_registrada({ jogada }) {
        estado.jaJoguei = true;
        estado.jogadaEscolhida = jogada;
    },

    // REVELAÇÃO (NOVO): os dois jogaram; o servidor espera um pouco antes do resultado.
    // O cronômetro some, porque a rodada já não aceita jogadas.
    revelando_resultado() {
        estado.revelando = true;
        estado.fimCronometro = null;
    },

    resultado_rodada(dados) {
        estado.revelando = false;   // REVELAÇÃO (NOVO): a pausa acabou
        estado.ultimaRodada = dados;
        estado.jaJoguei = false;
        estado.jogadaEscolhida = null;
        estado.fimCronometro = null;
        registrarLog(`Rodada ${dados.rodada}: ${textoRodada(dados)}`);
        if (dados.timeout) {
            registrarLog("⏰ Tempo esgotado.");
        }
    },

    fim_partida({ vencedor }) {
        estado.vencedor = vencedor;
        estado.fimCronometro = null;
        registrarLog(textoFimPartida());
    },

    login(mensagem) {
        registrarLog(mensagem);
    },

    logout(mensagem) {
        registrarLog(mensagem);
    },

    erro({ mensagem }) {
        if (estado.emSala) registrarLog(mensagem);
        else estado.erroLobby = mensagem;
    }
};

// RECONEXÃO: limpa tudo o que é da sala
function voltarAoLobby() {
    Object.assign(estado, {
        emSala: false,
        codigo: null,
        papel: null,
        status: "AGUARDANDO_OPONENTE",
        convite: false,
        fimConvite: null,
        fimCronometro: null,
        ultimaRodada: null,
        vencedor: null,
        pausada: false,
        logs: []
    });
}

// Setas do navegador
window.addEventListener("popstate", (event) => {
    if (!event.state?.emSala) {
        // "Voltar": sai da sala
        socket.emit("sair_sala");
        voltarAoLobby();
        renderizar();
    } else if (!estado.emSala) {
        // "Avançar" depois de ter saído: não há sala para onde voltar
        history.replaceState(null, "");
    }
});

// Ponto único de entrada dos eventos do servidor:
// atualiza o estado e, em seguida, redesenha a tela.
Object.entries(handlers).forEach(([evento, handler]) => {
    socket.on(evento, (dados) => {
        handler(dados);
        renderizar();
    });
});

// AÇÕES DO USUÁRIO
// Só emitem eventos. Quem muda o estado é a resposta do servidor.
Object.entries(botoesJogada).forEach(([jogada, botao]) => {
    botao.addEventListener("click", () => {
        socket.emit("jogada", jogada);
    });
});

botaoRevanche.addEventListener("click", () => {
    socket.emit("revanche");
});

// FILA (NOVO): resposta do espectador ao convite de vaga
botaoAceitarVaga.addEventListener("click", () => {
    socket.emit("aceitar_vaga");
});

botaoRecusarVaga.addEventListener("click", () => {
    socket.emit("recusar_vaga");
});

document.getElementById("criarSala").addEventListener("click", () => {
    estado.erroLobby = "";
    renderizar();
    socket.emit("criar_sala");
});

document.getElementById("sairSala").addEventListener("click", () => {
    if (confirm("Deseja sair da sala?")) history.back();
});

// Desenho inicial
renderizar();