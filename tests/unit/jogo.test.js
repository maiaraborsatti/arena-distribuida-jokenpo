const { determinarResultado } = require('../../jogo');

describe('determinarResultado', () => {

    test('pedra deve vencer tesoura', () => {
        expect(
            determinarResultado('pedra', 'tesoura')
        ).toBe('jogador1');
    });

    test('tesoura deve vencer papel', () => {
        expect(
            determinarResultado('tesoura', 'papel')
        ).toBe('jogador1');
    });

    test('papel deve vencer pedra', () => {
        expect(
            determinarResultado('papel', 'pedra')
        ).toBe('jogador1');
    });

    test('escolhas iguais devem resultar em empate', () => {
        expect(
            determinarResultado('pedra', 'pedra')
        ).toBe('empate');
    });

    test('escolha inválida deve ser rejeitada', () => {
        expect(
            determinarResultado('pedra', 'lagarto')
        ).toBe('jogada_invalida');
    });

});