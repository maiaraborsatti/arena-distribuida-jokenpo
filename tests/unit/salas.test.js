const {
    criarSala,
    consultarSala,
    liberarSala,
    listarSalas,
    STATUS_PARTIDA
} = require('../../salas');

// Limpa as salas antes de cada teste
beforeEach(() => {
    listarSalas().forEach((sala) => {
        liberarSala(sala.codigo);
    });
});

describe('Gerenciamento de salas', () => {

    // TESTE 1
    test('deve criar uma sala com estado inicial correto', () => {
        const sala = criarSala();

        expect(sala).toBeDefined();
        expect(sala.codigo).toMatch(/^\d{4}$/);
        expect(sala.status).toBe(STATUS_PARTIDA.AGUARDANDO);

        expect(sala.jogador1).toBeNull();
        expect(sala.jogador2).toBeNull();
        expect(sala.espectadores).toEqual([]);

        expect(sala.rodada).toBe(1);
        expect(sala.placarRodadas).toEqual({
            jogador1: 0,
            jogador2: 0
        });
    });

    // TESTE 2
    test('não deve criar duas salas com o mesmo código', () => {
        const sala1 = criarSala();
        const sala2 = criarSala();

        expect(sala1.codigo).not.toBe(sala2.codigo);
    });

    // TESTE 3
    test('deve consultar uma sala existente', () => {
        const sala = criarSala();

        const resultado = consultarSala(sala.codigo);

        expect(resultado).toBe(sala);
    });

    // TESTE 4
    test('deve retornar null ao consultar uma sala inexistente', () => {
        const resultado = consultarSala('9999');

        expect(resultado).toBeNull();
    });

    // TESTE 5
    test('deve listar todas as salas existentes', () => {
        const sala1 = criarSala();
        const sala2 = criarSala();

        const resultado = listarSalas();

        expect(resultado).toHaveLength(2);
        expect(resultado).toContain(sala1);
        expect(resultado).toContain(sala2);
    });

    // TESTE 6
    test('deve remover uma sala existente', () => {
        const sala = criarSala();

        const resultado = liberarSala(sala.codigo);

        expect(resultado).toBe(true);
        expect(consultarSala(sala.codigo)).toBeNull();
        expect(listarSalas()).toHaveLength(0);
    });

    // TESTE 7
    test('deve retornar false ao tentar remover uma sala inexistente', () => {
        const resultado = liberarSala('9999');

        expect(resultado).toBe(false);
    });

});