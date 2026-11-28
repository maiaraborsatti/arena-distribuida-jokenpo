//Constantes dos stados possíveis de uma partida
const STATUS_PARTIDA = {
    AGUARDANDO: "AGUARDANDO_OPONENTE",
    CARREGANDO: "CARREGANDO_PARTIDA",
    EM_ANDAMENTO: "EM_ANDAMENTO",
    ENCERRADA: "ENCERRADA"
};



// Cada sala guarda seus próprios participantes e o estado da própria partida.

const salas = new Map(); // codigo -> sala
const CARACTERES = "0123456789";

// Gera um código de 4 caracteres que ainda não está em uso
function gerarCodigo() {
    let codigo;
    do {
        codigo = "";
        for (let i = 0; i < 4; i++) {
            codigo += CARACTERES[Math.floor(Math.random() * CARACTERES.length)];
        }
    } while (salas.has(codigo));
    return codigo;
}

// Cria uma sala nova, vazia, e devolve o objeto da sala
function criarSala() {
    const codigo = gerarCodigo();
    const sala = {
        codigo,
        status: STATUS_PARTIDA.AGUARDANDO,
        jogador1: null,
        jogador2: null,
        espectadores: [],
        temporizador: null,
        temporizadorRodada: null,
        temporizadorProximaRodada: null,
        aceitandoJogadas: false,
        rodada: 1,
        placarRodadas: { jogador1: 0, jogador2: 0 },
        jogadas: {
            jogador1: null,
            jogador2: null
        },
        placarSessao: { jogador1: 0, jogador2: 0 },
        versao: 0,

        // FILA DE ESPECTADORES (NOVO)
        convite: null,              // convite de vaga pendente: { socket, timer } ou null
        recusaram: new Set()        // espectadores que já recusaram a vaga atual
    };
    salas.set(codigo, sala);
    return sala;
}

// Devolve a sala do código informado, ou null se não existir
function consultarSala(codigo) {
    return salas.get(codigo) || null;
}

// Remove a sala da memória; devolve true se ela existia
function liberarSala(codigo) {
    return salas.delete(codigo);
}

// Devolve todas as salas existentes (como array)
function listarSalas() {
    return [...salas.values()];
}

module.exports = { criarSala, consultarSala, liberarSala, listarSalas, STATUS_PARTIDA };