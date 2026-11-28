const { io: conectar } = require("socket.io-client");
const { server, io } = require("../../server");

jest.setTimeout(15000);

let clientes = [];

function aguardarEvento(socket, evento, timeout = 3000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off(evento, handler);
            reject(new Error(`Timeout aguardando evento: ${evento}`));
        }, timeout);

        function handler(dados) {
            clearTimeout(timer);
            resolve(dados);
        }

        socket.once(evento, handler);
    });
}

async function conectarCliente() {
    const cliente = conectar(`http://localhost:${server.address().port}`, {
        transports: ["websocket"],
        forceNew: true
    });

    clientes.push(cliente);

    await new Promise((resolve, reject) => {
        cliente.once("connect", resolve);
        cliente.once("connect_error", reject);
    });

    return cliente;
}

async function criarSalaComJogadores() {
    const jogador1 = await conectarCliente();

    const salaCriada = aguardarEvento(jogador1, "sala_entrada");

    jogador1.emit("criar_sala");

    const respostaCriacao = await salaCriada;
    const codigo = respostaCriacao.codigo;

    const jogador2 = await conectarCliente();

    const salaEntrou = aguardarEvento(jogador2, "sala_entrada");

    // O servidor espera um objeto contendo o código da sala.
    jogador2.emit("entrar_sala", { codigo });

    await salaEntrou;

    return { jogador1, jogador2, codigo };
}

async function aguardarPartidaIniciar(jogador) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            jogador.off("status_partida", handler);
            reject(new Error("A partida não iniciou dentro do tempo esperado."));
        }, 7000);

        function handler(dados) {
            if (dados.status !== "EM_ANDAMENTO") {
                return;
            }

            clearTimeout(timer);
            jogador.off("status_partida", handler);
            resolve(dados);
        }

        jogador.on("status_partida", handler);
    });
}

beforeAll(async () => {
    await new Promise(resolve => server.listen(0, resolve));
});

afterAll(async () => {
    clientes.forEach(cliente => cliente.disconnect());

    await new Promise(resolve => io.close(resolve));
});

describe("Integração - Partidas", () => {

    test("deve aceitar uma jogada válida durante a partida", async () => {
        const { jogador1 } = await criarSalaComJogadores();

        await aguardarPartidaIniciar(jogador1);

        const jogadaRegistrada = aguardarEvento(
            jogador1,
            "jogada_registrada"
        );

        jogador1.emit("jogada", "pedra");

        const resposta = await jogadaRegistrada;

        expect(resposta).toBeDefined();
    });

    test("deve rejeitar uma jogada inválida", async () => {
        const { jogador1 } = await criarSalaComJogadores();

        await aguardarPartidaIniciar(jogador1);

        const erro = aguardarEvento(jogador1, "erro");

        jogador1.emit("jogada", "lagarto");

        const resposta = await erro;

        expect(resposta.mensagem).toBe("Jogada inválida.");
    });

    test("deve rejeitar uma segunda jogada do mesmo jogador na rodada", async () => {
        const { jogador1 } = await criarSalaComJogadores();

        await aguardarPartidaIniciar(jogador1);

        const primeiraJogada = aguardarEvento(
            jogador1,
            "jogada_registrada"
        );

        jogador1.emit("jogada", "pedra");

        await primeiraJogada;

        const erro = aguardarEvento(jogador1, "erro");

        jogador1.emit("jogada", "papel");

        const resposta = await erro;

        expect(resposta.mensagem).toBe(
            "Você já realizou sua jogada nesta rodada."
        );
    });

    test("deve impedir que um espectador realize jogadas", async () => {
        const { jogador1, codigo } = await criarSalaComJogadores();

        await aguardarPartidaIniciar(jogador1);

        const espectador = await conectarCliente();

        const salaEntrou = aguardarEvento(espectador, "sala_entrada");

        espectador.emit("entrar_sala", { codigo });

        await salaEntrou;

        const erro = aguardarEvento(espectador, "erro");

        espectador.emit("jogada", "pedra");

        const resposta = await erro;

        expect(resposta.mensagem).toBe(
            "Espectadores não podem realizar jogadas."
        );
    });

    test("deve rejeitar jogada durante a espera pelo início da partida", async () => {
        const jogador1 = await conectarCliente();

        const salaCriada = aguardarEvento(jogador1, "sala_entrada");

        jogador1.emit("criar_sala");

        await salaCriada;

        const erro = aguardarEvento(jogador1, "erro");

        jogador1.emit("jogada", "pedra");

        const resposta = await erro;

        expect(resposta.mensagem).toBe(
            "A rodada já foi encerrada."
        );
    });
});
