const { io: conectar } = require("socket.io-client");
const { server, io } = require("../../server");

let clientes = [];

function aguardarEvento(socket, evento) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            socket.off(evento, handler);
            reject(new Error(`Timeout aguardando evento: ${evento}`));
        }, 3000);

        function handler(dados) {
            clearTimeout(timeout);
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

beforeAll(async () => {
    await new Promise(resolve => server.listen(0, resolve));
});

afterAll(async () => {
    clientes.forEach(cliente => cliente.disconnect());

    await new Promise(resolve => io.close(resolve));
});

describe("Integração das salas", () => {

    test("deve atribuir jogador1, jogador2 e espectador", async () => {
        const jogador1 = await conectarCliente();

        const entradaJogador1 = aguardarEvento(jogador1, "sala_entrada");
        jogador1.emit("criar_sala");

        const sala1 = await entradaJogador1;

        const jogador2 = await conectarCliente();

        const entradaJogador2 = aguardarEvento(jogador2, "sala_entrada");
        jogador2.emit("entrar_sala", { codigo: sala1.codigo });

        const sala2 = await entradaJogador2;

        const espectador = await conectarCliente();

        const entradaEspectador = aguardarEvento(espectador, "sala_entrada");
        espectador.emit("entrar_sala", { codigo: sala1.codigo });

        const sala3 = await entradaEspectador;

        expect(sala1.papel).toBe("jogador1");
        expect(sala2.papel).toBe("jogador2");
        expect(sala3.papel).toBe("espectador");

        expect(sala1.codigo).toBe(sala2.codigo);
        expect(sala2.codigo).toBe(sala3.codigo);
    });

    test("deve rejeitar entrada em sala inexistente", async () => {
        const cliente = await conectarCliente();

        const erro = aguardarEvento(cliente, "erro");

        cliente.emit("entrar_sala", { codigo: "9999" });

        const resposta = await erro;

        expect(resposta.codigo).toBe("SALA_INEXISTENTE");
        expect(resposta.mensagem).toBe("Sala não encontrada.");
    });

    test("deve permitir criar salas independentes", async () => {
        const cliente1 = await conectarCliente();
        const cliente2 = await conectarCliente();

        const entrada1 = aguardarEvento(cliente1, "sala_entrada");
        cliente1.emit("criar_sala");

        const sala1 = await entrada1;

        const entrada2 = aguardarEvento(cliente2, "sala_entrada");
        cliente2.emit("criar_sala");

        const sala2 = await entrada2;

        expect(sala1.codigo).not.toBe(sala2.codigo);
        expect(sala1.papel).toBe("jogador1");
        expect(sala2.papel).toBe("jogador1");
    });

    test("deve impedir que um cliente entre em outra sala enquanto já está em uma", async () => {
        const cliente = await conectarCliente();

        const entrada = aguardarEvento(cliente, "sala_entrada");
        cliente.emit("criar_sala");

        await entrada;

        const erro = aguardarEvento(cliente, "erro");

        cliente.emit("entrar_sala", { codigo: "9999" });

        const resposta = await erro;

        expect(resposta.codigo).toBe("JA_ESTA_EM_SALA");
    });


    test("deve atualizar a sala quando um jogador desconectar", async () => {
        const jogador1 = await conectarCliente();
        const entrada1 = aguardarEvento(jogador1, "sala_entrada");

        jogador1.emit("criar_sala");

        const sala = await entrada1;

        const jogador2 = await conectarCliente();
        const entrada2 = aguardarEvento(jogador2, "sala_entrada");

        jogador2.emit("entrar_sala", { codigo: sala.codigo });

        await entrada2;

        const statusAtualizado = aguardarEvento(jogador2, "status_partida");
        const notificacao = aguardarEvento(jogador2, "logout");

        jogador1.disconnect();

        const status = await statusAtualizado;
        const mensagem = await notificacao;

        expect(status.status).toBe("AGUARDANDO_OPONENTE");
        expect(mensagem).toContain("saiu");
    });
});
