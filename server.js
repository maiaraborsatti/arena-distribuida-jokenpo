const express = require("express");
const http = require("http");
const os = require('os');
const { Server } = require("socket.io");
const { criarSala, consultarSala, liberarSala, listarSalas, STATUS_PARTIDA } = require("./salas");
const { determinarResultado } = require("./jogo");

const ipv4 = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address
const app = express();
const server = http.createServer(app);
// RECONEXÃO: ping mais curto para perceber uma queda de internet em ~10s
// (o padrão do Socket.IO pode levar ~45s).
const io = new Server(server, { pingInterval: 5000, pingTimeout: 5000 });
const PORT = 3000;

const TEMPO_CARREGAMENTO_MS = 5000;
const TEMPO_RODADA_MS = 10000;
// NOVO: o número 3000 (pausa entre rodadas) estava repetido no código.
// Agora existe uma constante só, usada na função finalizarRodada.
const PAUSA_ENTRE_RODADAS_MS = 3000;
// FILA: tempo que o espectador tem para responder "Sim/Não" ao convite de vaga.
// Se não responder, vale como "Não" (senão um espectador ausente travaria a sala).
const TEMPO_CONVITE_MS = 15000;
const VITORIAS_PARA_GANHAR = 3; // Alterado de 2 para 3 Número de vitórias necessárias para encerrar a partida
const JOGADAS_VALIDAS = ["pedra", "papel", "tesoura"];
const TEMPO_REVELACAO_MS = 1500;
// RECONEXÃO: quanto tempo a vaga fica reservada para quem caiu.
const TOLERANCIA_PAGINA_MS = 8000;   // a página foi descarregada (F5 ou guia fechada)
const TOLERANCIA_QUEDA_MS = 30000;   // a conexão caiu (internet)

// RECONEXÃO: token da guia -> { socket, timer }
const sessoes = new Map();

app.use(express.static("public"));

function nomeDoPapel(papel) {
    return papel === "jogador1" ? "Jogador 1" : "Jogador 2";
}

function papelDoSocket(sala, socket) {
    if (sala.jogador1 === socket) return "jogador1";
    if (sala.jogador2 === socket) return "jogador2";
    return null;
}

function emitirStatus(sala) {
    io.to(sala.codigo).emit("status_partida", { status: sala.status });
}

function emitirPlacar(sala) {
    io.to(sala.codigo).emit("placar", {
        rodada: sala.rodada,
        placar: { ...sala.placarRodadas },
        // RF08: o placar da sessão (vitórias de partidas, acumuladas entre
        // revanches) vai junto, para o cliente nunca ficar com ele desatualizado.
        placarSessao: { ...sala.placarSessao }
    });
}

// RECONEXÃO: true se algum jogador está com a vaga reservada, mas desconectado
function alguemAusente(sala) {
    return Boolean(sala.jogador1?.data.ausente || sala.jogador2?.data.ausente);
}

// Tudo o que o cliente precisa para montar a tela da sala (entrada ou retorno)
function dadosDaEntrada(sala, papel) {
    const ativa =
        sala.status === STATUS_PARTIDA.CARREGANDO ||
        sala.status === STATUS_PARTIDA.EM_ANDAMENTO;

    return {
        codigo: sala.codigo,
        papel,
        status: sala.status,
        rodada: sala.rodada,
        placar: { ...sala.placarRodadas },
        // RF08: quem entra depois (inclusive espectador) já vê o placar da sessão.
        placarSessao: { ...sala.placarSessao },
        revanche: { ...(sala.revanche || { jogador1: false, jogador2: false }) },
        ultimaRodada: sala.ultimaRodada || null,
        vencedor: sala.vencedor || null,
        jogada: sala.jogadas[papel] || null,        // espectador nunca recebe jogadas
        tempoRestante: sala.temporizadorRodada ? Math.max(0, sala.fimRodada - Date.now()) : null,
        revelando: Boolean(sala.temporizadorRevelacao),
        pausada: ativa && alguemAusente(sala)
    };
}

// NOVO: decide o resultado da rodada a partir das jogadas guardadas.
// Antes essa lógica existia só dentro do timeout. Agora vale para os dois
// caminhos (todo mundo jogou / tempo esgotado):
//   - só um jogou        -> esse jogador vence a rodada
//   - ninguém jogou      -> empate
//   - os dois jogaram    -> regra normal do jokenpô
function calcularResultado(jogadas) {
    const { jogador1, jogador2 } = jogadas;

    if (jogador1 && !jogador2) return "jogador1";
    if (!jogador1 && jogador2) return "jogador2";
    if (!jogador1 && !jogador2) return "empate";

    return determinarResultado(jogador1, jogador2);
}

// Resumo das salas para o lobby (só dados simples, nada de sockets/timers)
function dadosDasSalas() {
    return listarSalas().map((sala) => ({
        codigo: sala.codigo,
        jogadores: (sala.jogador1 ? 1 : 0) + (sala.jogador2 ? 1 : 0),
        espectadores: sala.espectadores.length,
        status: sala.status
    }));
}

// Manda a lista para quem ainda está no lobby (não entrou em nenhuma sala)
function emitirListaSalas() {
    const lista = dadosDasSalas();
    for (const s of io.sockets.sockets.values()) {
        if (!s.data.codigo) s.emit("lista_salas", lista);
    }
}

// NOVO (CORREÇÃO #2): função única de fim de rodada.
// Antes, este bloco inteiro estava duplicado: uma cópia no timeout e outra
// no handler "jogada". Por isso o bug do placar final só existia nos dois
// lugares ao mesmo tempo, e qualquer ajuste precisava ser feito duas vezes.
function finalizarRodada(sala, timeout) {
    cancelarCronometroRodada(sala);
    sala.aceitandoJogadas = false;

    const jogadas = { ...sala.jogadas };
    const resultado = calcularResultado(jogadas);
    console.log(`Resultado da rodada ${sala.rodada}: ${resultado}${timeout ? " (tempo esgotado)" : ""}`);

    if (resultado === "jogador1" || resultado === "jogador2") {
        sala.placarRodadas[resultado]++;
    }

    // RECONEXÃO: guardado para reenviar a quem voltar
    sala.ultimaRodada = {
        rodada: sala.rodada,
        jogadas,
        resultado,
        timeout,
        placar: { ...sala.placarRodadas }
    };
    io.to(sala.codigo).emit("resultado_rodada", sala.ultimaRodada);

    sala.jogadas = { jogador1: null, jogador2: null };

    const houveVencedor =
        resultado !== "empate" &&
        sala.placarRodadas[resultado] >= VITORIAS_PARA_GANHAR;

    if (houveVencedor) {
        sala.status = STATUS_PARTIDA.ENCERRADA;
        sala.vencedor = resultado;
        emitirStatus(sala);

        // RF08: quem venceu a partida ganha 1 ponto no placar da sessão.
        // Isso precisa acontecer ANTES do emitirPlacar abaixo, que já leva o
        // placar da sessão atualizado. O reiniciarPartida não mexe nesse
        // campo, então ele sobrevive às revanches.
        sala.placarSessao[resultado]++;

        // CORREÇÃO #2: antes o placar NÃO era enviado neste ramo.
        // O cliente só atualiza o placar no evento "placar", então a tela
        // terminava a partida com o placar da rodada anterior (ex.: 2 x 1
        // quando o resultado final era 3 x 1).
        emitirPlacar(sala);

        io.to(sala.codigo).emit("fim_partida", {
            vencedor: resultado,
            placar: { ...sala.placarRodadas }
        });
        return;
    }

    if (resultado !== "empate") {
        sala.rodada++;
    }
    emitirPlacar(sala);

    sala.status = STATUS_PARTIDA.CARREGANDO;
    emitirStatus(sala);

    sala.temporizadorProximaRodada = setTimeout(() => {
        sala.temporizadorProximaRodada = null;

        if (sala.status !== STATUS_PARTIDA.CARREGANDO) {
            return;
        }

        sala.status = STATUS_PARTIDA.EM_ANDAMENTO;
        emitirStatus(sala);
        iniciarCronometroRodada(sala);
    }, PAUSA_ENTRE_RODADAS_MS);
}

// CORREÇÃO #2 (refatoração): o callback do timeout agora só confere o
// status e chama finalizarRodada(sala, true). Eram ~140 linhas duplicadas.
function iniciarCronometroRodada(sala) {
    cancelarCronometroRodada(sala);

    // RECONEXÃO: a rodada não corre enquanto um jogador está fora
    if (alguemAusente(sala)) {
        sala.aceitandoJogadas = false;
        io.to(sala.codigo).emit("partida_pausada");
        return;
    }

    // RECONEXÃO: se a rodada foi pausada, continua com o tempo que faltava
    // (senão bastaria apertar F5 para ganhar um cronômetro cheio)
    const duracao = sala.tempoRestante ?? TEMPO_RODADA_MS;
    sala.tempoRestante = null;
    sala.fimRodada = Date.now() + duracao;
    io.to(sala.codigo).emit("cronometro_iniciado", { duracao });
    sala.aceitandoJogadas = true;
    sala.temporizadorRodada = setTimeout(() => {
        sala.temporizadorRodada = null;
        sala.aceitandoJogadas = false;

        // Evita executar duas vezes a mesma rodada
        if (sala.status !== STATUS_PARTIDA.EM_ANDAMENTO) {
            return;
        }

        console.log(`Sala ${sala.codigo}: tempo da rodada esgotado!`);
        finalizarRodada(sala, true);
    }, duracao);
}

function cancelarCronometroRodada(sala) {
    if (sala.temporizadorRodada !== null) {
        clearTimeout(sala.temporizadorRodada);
        sala.temporizadorRodada = null;
    }
}

function cancelarTemporizadores(sala) {
    cancelarCronometroRodada(sala);
    if (
        sala.temporizadorProximaRodada
    ) {

        clearTimeout(
            sala.temporizadorProximaRodada
        );

        sala.temporizadorProximaRodada =null;
    }

    if (sala.temporizador) {
        clearTimeout(sala.temporizador);
        sala.temporizador = null;
    }
    
    if (sala.temporizadorRevelacao) {
        clearTimeout(sala.temporizadorRevelacao);
        sala.temporizadorRevelacao = null;
    }
}

function reiniciarPartida(sala) {
    cancelarTemporizadores(sala);
    sala.tempoRestante = null;
    sala.ultimaRodada = null;
    sala.vencedor = null;

    // CORREÇÃO #3: antes este campo ficava "true" depois de um disconnect
    // (ou de qualquer reinício). Agora a sala volta ao estado limpo:
    // ninguém joga até um novo cronômetro de rodada ser iniciado.
    sala.aceitandoJogadas = false;

    // REVANCHE: zera os aceites. Isso roda ao iniciar uma partida, ao começar
    // uma revanche e quando um jogador sai, então os pedidos nunca "vazam"
    // para a partida seguinte. (Também cria o campo na primeira partida,
    // por isso o salas.js não precisa mudar.)
    sala.revanche = { jogador1: false, jogador2: false };

    sala.rodada = 1;
    sala.placarRodadas = { jogador1: 0, jogador2: 0 };
    sala.jogadas = { jogador1: null, jogador2: null };
}

function iniciarCarregamento(sala) {
    reiniciarPartida(sala);
    sala.status = STATUS_PARTIDA.CARREGANDO;
    console.log(`Sala ${sala.codigo}: ${sala.status}`);
    emitirStatus(sala);

    // CORREÇÃO #1: removido o iniciarCronometroRodada(sala) que ficava aqui.
    // Ele começava o timer de 10s DURANTE o carregamento (5s), então na
    // primeira rodada os jogadores tinham só ~5s de verdade, enquanto o
    // cliente mostrava 10s. Agora o cronômetro começa junto com o status
    // EM_ANDAMENTO, como já acontecia nas rodadas seguintes e na revanche.
    emitirPlacar(sala);

    sala.temporizador = setTimeout(() => {
        sala.temporizador = null;
        sala.status = STATUS_PARTIDA.EM_ANDAMENTO;
        console.log(`Sala ${sala.codigo}: ${sala.status}`);
        emitirStatus(sala);

        // CORREÇÃO #1: o cronômetro da rodada passou a ser iniciado aqui,
        // só depois que a partida realmente entrou em andamento.
        iniciarCronometroRodada(sala);
    }, TEMPO_CARREGAMENTO_MS);
}

// ---------------------------------------------------------------------
// RECONEXÃO: pausa e retomada
// ---------------------------------------------------------------------
function pausarPartida(sala) {
    // Se os dois já tinham jogado, a rodada vale: apura antes de pausar.
    if (sala.temporizadorRevelacao) {
        clearTimeout(sala.temporizadorRevelacao);
        sala.temporizadorRevelacao = null;
        finalizarRodada(sala, false);
    }

    if (
        sala.status !== STATUS_PARTIDA.CARREGANDO &&
        sala.status !== STATUS_PARTIDA.EM_ANDAMENTO
    ) return;

    // Guarda o tempo que faltava (só se havia uma rodada correndo)
    if (sala.temporizadorRodada) {
        sala.tempoRestante = Math.max(0, sala.fimRodada - Date.now());
    }

    cancelarTemporizadores(sala);
    sala.aceitandoJogadas = false;
    io.to(sala.codigo).emit("partida_pausada");
}

// Retoma só se todos voltaram e a partida está parada (sem nenhum timer).
// As jogadas já feitas são mantidas e o cronômetro continua de onde parou.
function retomarPartida(sala) {
    if (alguemAusente(sala)) return;
    if (
        sala.status !== STATUS_PARTIDA.CARREGANDO &&
        sala.status !== STATUS_PARTIDA.EM_ANDAMENTO
    ) return;
    if (sala.temporizador || sala.temporizadorRodada ||
        sala.temporizadorProximaRodada || sala.temporizadorRevelacao) return;

    sala.status = STATUS_PARTIDA.EM_ANDAMENTO;
    emitirStatus(sala);
    iniciarCronometroRodada(sala);
}

// ---------------------------------------------------------------------
// FILA DE ESPECTADORES (NOVO)
// Quando abre uma vaga de jogador, o espectador mais antigo da fila recebe
// um convite ("Quer entrar? Sim / Não"):
//   - Sim: vira jogador (e a partida começa se a sala ficar completa);
//   - Não (ou sem resposta no tempo): vai para o fim da fila e o convite
//     passa para o próximo;
//   - Se ninguém quiser, a sala fica aguardando um novo jogador.
// sala.convite   = convite pendente ({ socket, timer }) ou null
// sala.recusaram = quem já disse "não" para a vaga atual (não é convidado de novo)
// ---------------------------------------------------------------------

// Primeiro espectador da fila que ainda não recusou a vaga atual
function proximoDaFila(sala) {
    return sala.espectadores.find((s) => !s.data.ausente && !sala.recusaram.has(s)) || null;
}

function cancelarConvite(sala) {
    if (sala.convite) {
        clearTimeout(sala.convite.timer);
        sala.convite = null;
    }
}

// Se existe vaga, não há convite pendente e há alguém na fila: convida.
function oferecerVaga(sala) {
    if (sala.convite) return;                      // já tem convite em aberto
    if (sala.jogador1 && sala.jogador2) return;    // não há vaga

    const proximo = proximoDaFila(sala);
    if (!proximo) return;                          // ninguém na fila: sala aguarda

    console.log(`Sala ${sala.codigo}: vaga oferecida a um espectador`);
    sala.convite = {
        socket: proximo,
        expira: Date.now() + TEMPO_CONVITE_MS,
        // usa sala.convite.socket porque o socket muda se a pessoa reconectar
        timer: setTimeout(() => recusarVaga(sala, sala.convite.socket, true), TEMPO_CONVITE_MS)
    };
    proximo.emit("convite_vaga", { duracao: TEMPO_CONVITE_MS });

    // Avisa a sala só no primeiro convite de cada vaga (evita repetir a mensagem)
    if (sala.recusaram.size === 0) {
        io.to(sala.codigo).emit("login", "Uma vaga abriu! Convidando um espectador para jogar...");
    }
}

// Espectador disse "não" (ou deixou o tempo acabar): vai para o fim da fila.
function recusarVaga(sala, socket, porTempo) {
    if (!sala.convite || sala.convite.socket !== socket) return;

    cancelarConvite(sala);
    sala.recusaram.add(socket);

    sala.espectadores = sala.espectadores.filter((s) => s !== socket);
    sala.espectadores.push(socket);

    console.log(`Sala ${sala.codigo}: espectador ${porTempo ? "não respondeu" : "recusou"} a vaga`);
    socket.emit("convite_encerrado");
    if (porTempo) {
        socket.emit("login", "Tempo esgotado: você continua como espectador.");
    }

    if (proximoDaFila(sala)) {
        oferecerVaga(sala);
    } else {
        io.to(sala.codigo).emit("login", "Nenhum espectador quis a vaga. Aguardando novo jogador...");
    }
}

function entrarNaSala(socket, sala) {
    let papel;

    // FILA (mudou): antes, quem entrava ocupava a vaga livre direto. Agora, se
    // há espectador na fila esperando a vaga, o recém-chegado entra na fila
    // (senão furaria a fila). Se ninguém na fila quer a vaga, ele ocupa a vaga.
    const haFila = proximoDaFila(sala) !== null;

    if (sala.jogador1 === null && !haFila) {
        sala.jogador1 = socket;
        papel = "jogador1";
    } else if (sala.jogador2 === null && !haFila) {
        sala.jogador2 = socket;
        papel = "jogador2";
    } else {
        sala.espectadores.push(socket);
        papel = "espectador";
    }
    console.log(`${papel} conectado na sala ${sala.codigo}`);

    socket.join(sala.codigo);
    socket.data.codigo = sala.codigo;

    socket.emit("sala_entrada", dadosDaEntrada(sala, papel));
    io.to(sala.codigo).emit("login", `${papel === "espectador" ? "Um espectador" : nomeDoPapel(papel)} entrou na sala.`);

    if (papel !== "espectador" && sala.jogador1 && sala.jogador2) {
        iniciarCarregamento(sala);
    }

    // FILA: se existe vaga livre e este espectador pode ocupá-la, convida.
    if (papel === "espectador") {
        oferecerVaga(sala);
    }
}

// Saída definitiva: libera a vaga (antes isso ficava direto no "disconnect")
function removerDaSala(socket) {
    const sala = consultarSala(socket.data.codigo);
    if (!sala) return;

    const papel = papelDoSocket(sala, socket);
    socket.leave(sala.codigo);
    socket.data.codigo = null;
    sala.recusaram.delete(socket);

    if (papel) {
        sala[papel] = null;

        // RF08: o placar da sessão pertence a esta dupla de jogadores.
        // Se alguém sai, quem entrar no lugar começa do zero (o
        // emitirPlacar logo abaixo já avisa os clientes).
        sala.placarSessao = { jogador1: 0, jogador2: 0 };

        reiniciarPartida(sala);
        sala.status = STATUS_PARTIDA.AGUARDANDO;
        emitirStatus(sala);
        emitirPlacar(sala);
        io.to(sala.codigo).emit("logout", `${nomeDoPapel(papel)} saiu. Aguardando novo jogador...`);

        // FILA: abriu uma vaga nova. Todos na fila podem ser convidados
        // de novo (zera quem tinha recusado a vaga anterior).
        sala.recusaram.clear();
        oferecerVaga(sala);
    } else {
        // FILA: se este espectador estava com o convite em aberto,
        // cancela o convite (e o timer) antes de removê-lo.
        if (sala.convite && sala.convite.socket === socket) {
            cancelarConvite(sala);
        }
        sala.espectadores = sala.espectadores.filter((s) => s !== socket);
        io.to(sala.codigo).emit("logout", "Um espectador saiu.");

        // O convite que ele segurava passa para o próximo da fila.
        oferecerVaga(sala);
    }

    if (!sala.jogador1 && !sala.jogador2 && sala.espectadores.length === 0) {
        liberarSala(sala.codigo);
        console.log(`Sala ${sala.codigo} removida.`);
    }
    emitirListaSalas()
}

// RECONEXÃO: o socket novo assume o lugar do antigo dentro da sala
function restaurarNaSala(antigo, novo, sala) {
    const papel = papelDoSocket(sala, antigo) || "espectador";

    if (papel === "espectador") {
        sala.espectadores = sala.espectadores.map((s) => (s === antigo ? novo : s));
    } else {
        sala[papel] = novo;
    }
    if (sala.recusaram.delete(antigo)) sala.recusaram.add(novo);
    if (sala.convite && sala.convite.socket === antigo) sala.convite.socket = novo;

    antigo.leave(sala.codigo);
    antigo.data.codigo = null;
    novo.data.codigo = sala.codigo;
    novo.join(sala.codigo);

    console.log(`${papel} voltou para a sala ${sala.codigo}`);
    novo.emit("sala_entrada", dadosDaEntrada(sala, papel));
    novo.to(sala.codigo).emit("login", `${papel === "espectador" ? "Um espectador" : nomeDoPapel(papel)} voltou.`);

    if (sala.convite && sala.convite.socket === novo) {
        novo.emit("convite_vaga", { duracao: Math.max(0, sala.convite.expira - Date.now()) });
    }

    retomarPartida(sala);
    oferecerVaga(sala);
}

// RECONEXÃO: ao conectar, verifica se esta guia já tinha uma sessão
function recuperarSessao(socket, token) {
    const anterior = sessoes.get(token);
    sessoes.set(token, { socket, timer: null });

    // naSala = o navegador está na entrada do histórico que representa a sala.
    // Se for false, a pessoa usou a seta "voltar".
    const naSala = Boolean(socket.handshake.auth.naSala);

    if (anterior) {
        clearTimeout(anterior.timer);
        const antigo = anterior.socket;

        // O servidor ainda não tinha percebido a queda (ou a guia foi duplicada).
        // Como a sessão já aponta para o novo, o "disconnect" do antigo é ignorado.
        if (antigo.connected) antigo.disconnect(true);

        const sala = consultarSala(antigo.data.codigo);
        if (sala) {
            if (naSala) return restaurarNaSala(antigo, socket, sala);
            return removerDaSala(antigo);
        }
    }

    // O cliente acha que está numa sala, mas o prazo venceu ou o servidor reiniciou
    if (naSala) socket.emit("sessao_expirada");
}

io.on("connection", (socket) => {
    const recebido = socket.handshake.auth.token;
    const token = typeof recebido === "string" && recebido.length <= 100
    ? recebido
    : socket.id; // se vier algo estranho, usa o ID do próprio socket

    console.log("Um jogador entrou!");
    socket.on("criar_sala", () => {
        if (socket.data.codigo) {
            return socket.emit("erro", { codigo: "JA_ESTA_EM_SALA", mensagem: "Você já está em uma sala." });
        }
        entrarNaSala(socket, criarSala());
        emitirListaSalas()
    });

    socket.on("entrar_sala", (dados) => {
        if (socket.data.codigo) {
            return socket.emit("erro", { codigo: "JA_ESTA_EM_SALA", mensagem: "Você já está em uma sala." });
        }
        const sala = consultarSala(dados && dados.codigo);
        if (!sala) {
            return socket.emit("erro", { codigo: "SALA_INEXISTENTE", mensagem: "Sala não encontrada." });
        }
        entrarNaSala(socket, sala);
        emitirListaSalas()
    });

    socket.on("jogada", (jogada) => {
        const sala = consultarSala(socket.data.codigo);
        if (!sala) return;
        if (!sala.aceitandoJogadas) {

    return socket.emit("erro",
        {
            mensagem:"A rodada já foi encerrada."
        }
    );
}
 // 
// ISSUE #18
// Bloqueia jogadas após o timeout

        if (
            sala.status !==
            STATUS_PARTIDA.EM_ANDAMENTO
        ) {

    return socket.emit(
        "erro",
        {
            mensagem:"A partida ainda não está em andamento."
        }
    );
}

if (
    sala.temporizadorRodada === null
) {

    return socket.emit(
        "erro",
        {
            mensagem:
                "O tempo da rodada acabou."
        }
    );
}
      
        const jogador = papelDoSocket(sala, socket);
        if (!jogador) {
            return socket.emit("erro", { mensagem: "Espectadores não podem realizar jogadas." });
        }

        if (!JOGADAS_VALIDAS.includes(jogada)) {
            return socket.emit("erro", { mensagem: "Jogada inválida." });
        }

        if (sala.jogadas[jogador] !== null) {
            return socket.emit("erro", { mensagem: "Você já realizou sua jogada nesta rodada." });
        }

        sala.jogadas[jogador] = jogada;

        // CORREÇÃO #4: removido o bloco
        //   if (sala.temporizadorRodada === null) iniciarCronometroRodada(sala);
        // Era código morto: logo acima já existe um return de erro quando
        // temporizadorRodada é null, então esta condição nunca era verdadeira.

        console.log(`${jogador} escolheu: ${jogada}`);

        socket.emit("jogada_registrada", { jogada });
        socket.to(sala.codigo).emit("login", `${nomeDoPapel(jogador)} já jogou!`);

        // Ainda falta a jogada do outro jogador: espera.
        if (sala.jogadas.jogador1 === null || sala.jogadas.jogador2 === null) return;

        // CORREÇÃO #2 (refatoração): todo o bloco que calculava o resultado,
        // atualizava o placar, emitia os eventos e agendava a próxima rodada
        // (cerca de 60 linhas) foi substituído por esta chamada.
        // Os dois jogaram: pausa curta antes de revelar o resultado.
        // Para o cronômetro e trava novas jogadas durante a espera.
        cancelarCronometroRodada(sala);
        sala.aceitandoJogadas = false;
        io.to(sala.codigo).emit("revelando_resultado");   // opcional (passo 4)

        sala.temporizadorRevelacao = setTimeout(() => {
            sala.temporizadorRevelacao = null;
            if (sala.status !== STATUS_PARTIDA.EM_ANDAMENTO) return; // alguém saiu nesse meio-tempo
            finalizarRodada(sala, false);
        }, TEMPO_REVELACAO_MS);
            });

    socket.on("revanche", () => {
        const sala = consultarSala(socket.data.codigo);
        if (!sala) return;
        if (sala.status !== STATUS_PARTIDA.ENCERRADA) return;
        const papel = papelDoSocket(sala, socket);
        if (!papel) return; // espectador não pede revanche

        // REVANCHE (aceite dos dois): antes, o clique de UM jogador já
        // iniciava a nova partida. Agora cada clique só registra o aceite
        // daquele jogador, e a partida começa quando os dois tiverem aceitado.
        if (sala.revanche[papel]) return; // já aceitou: ignora clique repetido
        sala.revanche[papel] = true;
        console.log(`Sala ${sala.codigo}: ${papel} aceitou a revanche`);

        // Ainda falta o outro jogador: avisa a sala e espera.
        if (!(sala.revanche.jogador1 && sala.revanche.jogador2)) {
            io.to(sala.codigo).emit("revanche_status", { ...sala.revanche });
            io.to(sala.codigo).emit("login", `${nomeDoPapel(papel)} quer revanche.`);
            return;
        }

        // Os dois aceitaram: nova partida (o reiniciarPartida zera os aceites).
        reiniciarPartida(sala);
        sala.status = STATUS_PARTIDA.EM_ANDAMENTO;
        emitirStatus(sala);
        emitirPlacar(sala);
        iniciarCronometroRodada(sala)
        io.to(sala.codigo).emit("login", "Nova partida iniciada!");
    });

    // FILA (NOVO): o espectador convidado respondeu "Sim, quero jogar".
    socket.on("aceitar_vaga", () => {
        const sala = consultarSala(socket.data.codigo);
        if (!sala) return;
        // Só vale para quem realmente está com o convite em aberto
        if (!sala.convite || sala.convite.socket !== socket) return;

        cancelarConvite(sala);
        socket.emit("convite_encerrado");

        const papel =
            sala.jogador1 === null ? "jogador1" :
            sala.jogador2 === null ? "jogador2" : null;

        if (!papel) {
            return socket.emit("erro", { mensagem: "A vaga já foi preenchida." });
        }

        sala.espectadores = sala.espectadores.filter((s) => s !== socket);
        sala[papel] = socket;
        console.log(`Sala ${sala.codigo}: espectador virou ${papel}`);

        // Reenvia sala_entrada com o papel novo: o cliente já sabe tratar isso
        socket.emit("sala_entrada", dadosDaEntrada(sala, papel));
        io.to(sala.codigo).emit("login", `Um espectador entrou como ${nomeDoPapel(papel)}.`);

        if (sala.jogador1 && sala.jogador2) {
            iniciarCarregamento(sala);   // sala completa: nova partida começa
        } else {
            oferecerVaga(sala);          // ainda sobra vaga: convida o próximo
        }
        emitirListaSalas()
    });

    // FILA (NOVO): o espectador convidado respondeu "Não".
    socket.on("recusar_vaga", () => {
        const sala = consultarSala(socket.data.codigo);
        if (!sala) return;
        recusarVaga(sala, socket, false);
    });

    // Seta "voltar" do navegador: saída imediata, sem tolerância
    socket.on("sair_sala", () => {
        removerDaSala(socket);
    });

    socket.on("disconnect", (motivo) => {
        console.log(`Um jogador desconectou`);

        const sessao = sessoes.get(token);
        if (!sessao || sessao.socket !== socket) return; // já foi substituído

        const sala = consultarSala(socket.data.codigo);
        if (!sala) {
            sessoes.delete(token);
            return;
        }

        // RECONEXÃO: não remove na hora. Reserva a vaga e espera a pessoa voltar.
        socket.data.ausente = true;
        const tolerancia = motivo === "client namespace disconnect"
            ? TOLERANCIA_PAGINA_MS
            : TOLERANCIA_QUEDA_MS;

        sessao.timer = setTimeout(() => {
            sessoes.delete(token);
            removerDaSala(socket);
        }, tolerancia);

        const papel = papelDoSocket(sala, socket);
        if (papel) {
            io.to(sala.codigo).emit("logout", `${nomeDoPapel(papel)} perdeu a conexão. Aguardando voltar...`);
            pausarPartida(sala);
        }
    });

    recuperarSessao(socket, token);
    emitirListaSalas()
});

server.listen(PORT, () => {
    console.log(`Servidor rodando na porta ${PORT}`);
    console.log(`Acesse: http://${ipv4}:${PORT}`);
});
