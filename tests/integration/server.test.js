const { io: criarCliente } = require("socket.io-client");
const { server, io } = require("../../server");

let cliente1;
let cliente2;
let endereco;

function aguardarEvento(socket, evento) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            socket.off(evento, receberEvento);
            reject(new Error(`Timeout aguardando evento: ${evento}`));
        }, 3000);

        function receberEvento(dados) {
            clearTimeout(timeout);
            resolve(dados);
        }

        socket.once(evento, receberEvento);
    });
}

describe("Integração - salas via Socket.IO", () => {
    beforeAll(async () => {
        await new Promise((resolve) => {
            server.listen(0, resolve);
        });

        const porta = server.address().port;
        endereco = `http://127.0.0.1:${porta}`;
    });

    afterAll(async () => {
        if (cliente1) cliente1.disconnect();
        if (cliente2) cliente2.disconnect();

        // Dá tempo para o servidor processar as desconexões
        await new Promise((resolve) => setTimeout(resolve, 100));

        await new Promise((resolve) => {
            io.close(resolve);
        });
    });

    test("dois jogadores devem entrar na mesma sala com papéis diferentes", async () => {
        // Conecta o primeiro jogador
        cliente1 = criarCliente(endereco, {
            transports: ["websocket"]
        });

        await aguardarEvento(cliente1, "connect");

        // Prepara o recebimento antes de solicitar a criação
        const entradaJogador1 = aguardarEvento(cliente1, "sala_entrada");

        cliente1.emit("criar_sala");

        const dadosJogador1 = await entradaJogador1;

        expect(dadosJogador1.codigo).toBeTruthy();
        expect(dadosJogador1.papel).toBe("jogador1");
        expect(dadosJogador1.status).toBe("AGUARDANDO_OPONENTE");

        // Conecta o segundo jogador
        cliente2 = criarCliente(endereco, {
            transports: ["websocket"]
        });

        await aguardarEvento(cliente2, "connect");

        // Prepara os eventos antes de entrar na sala
        const entradaJogador2 = aguardarEvento(cliente2, "sala_entrada");
        const statusJogador1 = aguardarEvento(cliente1, "status_partida");
        const statusJogador2 = aguardarEvento(cliente2, "status_partida");

        cliente2.emit("entrar_sala", {
            codigo: dadosJogador1.codigo
        });

        const dadosJogador2 = await entradaJogador2;

        expect(dadosJogador2.codigo).toBe(dadosJogador1.codigo);
        expect(dadosJogador2.papel).toBe("jogador2");

        // Os dois devem receber o status de carregamento
        const status1 = await statusJogador1;
        const status2 = await statusJogador2;

        expect(status1.status).toBe("CARREGANDO_PARTIDA");
        expect(status2.status).toBe("CARREGANDO_PARTIDA");
    });
});
