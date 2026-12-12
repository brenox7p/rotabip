// Testes do leitor de etiquetas: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLabel, parseTyped, parseCorreiosDM, classifyCode, cepCheckDigit, sameAddress, streetSimilarity,
  expandStreet, mergeWithCEP, findCEPs, U } from '../js/parser.js';

function check(r, exp) {
  for (const [k, v] of Object.entries(exp)) assert.equal(r[k], v, `${k}: esperado "${v}", veio "${r[k]}"\n${JSON.stringify(r, null, 1)}`);
}

test('Correios: destinatário em cima, remetente embaixo', () => {
  const r = parseLabel(`DESTINATÁRIO
MARIA APARECIDA DOS SANTOS
RUA DOUTOR CESARIO MOTA JUNIOR, 112 APTO 32
VILA BUARQUE
01221-020 SAO PAULO/SP
REMETENTE: LOJA EXEMPLO LTDA
AV. BRASIL, 1500
JARDIM AMERICA
01430-001 SAO PAULO/SP`);
  check(r, { street: 'Rua Doutor Cesario Mota Junior', number: '112', complement: 'Apto 32', neighborhood: 'Vila Buarque',
    city: 'Sao Paulo', state: 'SP', cep: '01221020', recipient: 'Maria Aparecida dos Santos', confidence: 'high' });
});

test('Mercado Livre: campos rotulados', () => {
  const r = parseLabel(`Mercado Envios
Pacote 1/1
Destinatário: João Pereira (JOAOP123)
Endereço: Av. Paulista 1578, Apto 121
Referência: portaria 24h
Bairro: Bela Vista
CEP: 01310-200 - São Paulo, São Paulo`);
  check(r, { street: 'Avenida Paulista', number: '1578', complement: 'Apto 121', neighborhood: 'Bela Vista',
    city: 'São Paulo', state: 'SP', cep: '01310200', recipient: 'João Pereira', notes: 'portaria 24h' });
});

test('Shopee: tudo numa linha separada por vírgulas', () => {
  const r = parseLabel(`SPX Express
BR2468013579A
DESTINATÁRIO
Carlos Eduardo Lima
Rua Sete de Setembro, 455, Casa 2, Centro, Curitiba, PR, 80060070
REMETENTE
Loja Tal
Rua X, 10, Bairro, Cidade, SP, 01001000`);
  check(r, { street: 'Rua Sete de Setembro', number: '455', complement: 'Casa 2', neighborhood: 'Centro',
    city: 'Curitiba', state: 'PR', cep: '80060070', recipient: 'Carlos Eduardo Lima' });
});

test('Amazon: cidade e UF separados por espaço', () => {
  const r = parseLabel(`ENTREGAR PARA:
ANA BEATRIZ COSTA
AV ENGENHEIRO LUIZ CARLOS BERRINI 1376
CONJ 42
CIDADE MONCOES
SAO PAULO SP 04571-000
BR`);
  check(r, { street: 'Avenida Engenheiro Luiz Carlos Berrini', number: '1376', complement: 'Conj 42',
    neighborhood: 'Cidade Moncoes', city: 'Sao Paulo', state: 'SP', cep: '04571000', recipient: 'Ana Beatriz Costa' });
});

test('Ruído de OCR (0 no lugar de O, l no lugar de I)', () => {
  const r = parseLabel(`DESTlNATARIO
J0SE CARLOS SILVA
R. ANT0NIO DE BARROS, 1O2O
JD. SAO PAULO
O2045-000 SAO PAULO - SP`);
  check(r, { street: 'Rua Antonio de Barros', number: '1020', neighborhood: 'Jardim Sao Paulo', city: 'Sao Paulo', state: 'SP', cep: '02045000' });
});

test('Número na linha de baixo', () => {
  const r = parseLabel(`DESTINATARIO: PEDRO HENRIQUE
RUA DAS ACACIAS
Nº 45 - FUNDOS
JARDIM DAS FLORES
13087-500 CAMPINAS/SP`);
  check(r, { street: 'Rua das Acacias', number: '45', complement: 'Fundos', neighborhood: 'Jardim das Flores',
    city: 'Campinas', state: 'SP', cep: '13087500', recipient: 'Pedro Henrique' });
});

test('Formulário completo com telefone', () => {
  const r = parseLabel(`Destinatário: Fernanda Alves
Logradouro: Rua Marechal Deodoro
Número: 300
Complemento: Bloco B Apto 12
Bairro: Centro
Cidade: Santo André
UF: SP
CEP: 09010-000
Tel: (11) 98765-4321`);
  check(r, { street: 'Rua Marechal Deodoro', number: '300', complement: 'Bloco B Apto 12', neighborhood: 'Centro',
    city: 'Santo André', state: 'SP', cep: '09010000', phone: '11987654321', recipient: 'Fernanda Alves' });
});

test('Flex: CEP sem dois-pontos e cidade em linha própria', () => {
  const r = parseLabel(`FLEX
Venda: 2000004567891234
DESTINATÁRIO
Luiza Martins
Rua Haddock Lobo, 595 - Apto 51
Cerqueira César
CEP 01414-001
São Paulo - SP`);
  check(r, { street: 'Rua Haddock Lobo', number: '595', complement: 'Apto 51', neighborhood: 'Cerqueira César',
    city: 'São Paulo', state: 'SP', cep: '01414001', recipient: 'Luiza Martins' });
});

test('Números no nome da rua', () => {
  check(parseLabel('Rua 25 de Março, 1000 - Centro\n01021-200 São Paulo/SP'), { street: 'Rua 25 de Março', number: '1000', neighborhood: 'Centro' });
  check(parseLabel('AV 9 DE JULHO 500\nBELA VISTA\n01313-000 SAO PAULO/SP'), { street: 'Avenida 9 de Julho', number: '500' });
  check(parseLabel('RUA 7 120\nCENTRO\n74000-000 GOIANIA/GO'), { street: 'Rua 7', number: '120' });
  check(parseLabel('R. JOSE BONIFACIO 45 CASA 2\n15000-000 SAO JOSE DO RIO PRETO/SP'), { street: 'Rua Jose Bonifacio', number: '45', complement: 'Casa 2' });
});

test('Sem número: pede revisão', () => {
  const r = parseLabel('Rua das Palmeiras - Centro\n88000-000 Florianópolis/SC');
  check(r, { street: 'Rua das Palmeiras', number: '', neighborhood: 'Centro', city: 'Florianópolis', state: 'SC', cep: '88000000' });
  assert.ok(r.review.includes('Número não identificado'));
  check(parseLabel('Rua das Palmeiras, S/N\n88000-000 Florianópolis/SC'), { number: 'S/N' });
});

test('CEP não é confundido com número da casa', () => {
  const r = parseLabel('Travessa Boa Vista - Centro - 01234-567');
  check(r, { street: 'Travessa Boa Vista', number: '', cep: '01234567' });
});

test('Texto ilegível', () => {
  const r = parseLabel('@@ ## ;;\n~~~');
  assert.equal(r.confidence, 'low');
  assert.ok(r.review.length > 0);
});

test('Digitado: CEP + número', () => {
  check(parseTyped('01310-100 1578'), { cep: '01310100', number: '1578' });
  check(parseTyped('01310100, 200 apto 3'), { cep: '01310100', number: '200', complement: 'apto 3' });
  check(parseTyped('av paulista 1578'), { street: 'Avenida Paulista', number: '1578' });
  check(parseTyped('rua augusta, 900, consolação, são paulo'), { street: 'Rua Augusta', number: '900' });
  check(parseTyped('Paulista 1578'), { street: 'Paulista', number: '1578' });
});

test('DataMatrix dos Correios', () => {
  const cep = '01310100', dig = cepCheckDigit(cep);
  assert.equal(dig, 4);
  const s = cep + '01578' + '04571000' + '00010' + dig + '51' + 'AB123456789BR' + '250000000000' + '0071234567' + '03220' + '00'
    + '01578' + 'APTO 12'.padEnd(20) + '00000' + '011987654321' + '-23.561410' + '-46.655881' + '|' + ''.padEnd(30);
  const r = parseCorreiosDM(s);
  assert.deepEqual({ cep: r.cep, number: r.number, complement: r.complement, tracking: r.tracking }, { cep, number: '1578', complement: 'APTO 12', tracking: 'AB123456789BR' });
  const c = classifyCode(s, 'data_matrix');
  assert.equal(c.kind, 'correios'); assert.equal(c.id, 'AB123456789BR');
  assert.equal(parseCorreiosDM('123456'), null);
});

test('Classificação de códigos', () => {
  assert.deepEqual(classifyCode('{"id":"41234567890","t":"lm"}', 'qr_code'), { kind: 'json', id: '41234567890' });
  assert.equal(classifyCode('7891234567895', 'ean_13').kind, 'product');
  assert.deepEqual(classifyCode('01310100', 'code_128'), { kind: 'cep', cep: '01310100' });
  assert.deepEqual(classifyCode('QB123456789BR', 'code_128'), { kind: 'tracking', id: 'QB123456789BR' });
  assert.equal(classifyCode('BR2468013579A', 'code_128').kind, 'generic');
  assert.equal(classifyCode('', 'code_128'), null);
});

test('Comparação de ruas e mesmo endereço', () => {
  assert.ok(streetSimilarity('R. Dr. Cesário Mota Jr', 'Rua Doutor Cesário Mota Júnior') >= 0.66);
  assert.ok(streetSimilarity('Av. Paulista', 'Avenida Paulista') === 1);
  assert.ok(streetSimilarity('Rua Augusta', 'Rua Haddock Lobo') === 0);
  assert.ok(sameAddress({ street: 'Av. Paulista', number: '1578', cep: '01310200' }, { street: 'Avenida Paulista', number: '1578', cep: '' }));
  assert.ok(!sameAddress({ street: 'Av. Paulista', number: '1578' }, { street: 'Avenida Paulista', number: '1580' }));
  assert.ok(!sameAddress({ street: 'Av. Paulista', number: '10', complement: 'Apto 1' }, { street: 'Avenida Paulista', number: '10', complement: 'Apto 2' }));
});

test('Expansão de abreviações', () => {
  assert.equal(expandStreet('R. DR. JOAO PESSOA'), 'Rua Doutor Joao Pessoa');
  assert.equal(expandStreet('AV. PRES. VARGAS'), 'Avenida Presidente Vargas');
  assert.equal(expandStreet('Al. Santos'), 'Alameda Santos');
  assert.equal(expandStreet('Rua Ver o Peso'), 'Rua Ver o Peso');
});

test('CEP do ViaCEP corrige rua lida com erro', () => {
  const p = parseLabel('RUA HADOCK LOB0, 595\n01414-001');
  const m = mergeWithCEP(p, { street: 'Rua Haddock Lobo', neighborhood: 'Cerqueira César', city: 'São Paulo', state: 'SP' });
  check(m, { street: 'Rua Haddock Lobo', number: '595', neighborhood: 'Cerqueira César', city: 'São Paulo', state: 'SP', confidence: 'high' });
  const conflict = mergeWithCEP(parseLabel('RUA AUGUSTA, 10\n01414-001'), { street: 'Rua Haddock Lobo', city: 'São Paulo', state: 'SP' });
  assert.equal(conflict.street, 'Rua Augusta');
  assert.ok(conflict.review.includes('Rua lida difere da rua do CEP'));
});

test('findCEPs ignora sequências longas e telefones', () => {
  assert.deepEqual(findCEPs(U('Pedido 2000004567891234')), []);
  assert.deepEqual(findCEPs(U('Tel (11) 98765-4321')), []);
  assert.equal(findCEPs(U('CEP 01.310-100'))[0].cep, '01310100');
});

test('OCR real: barra lida como I e linha quebrada', () => {
  check(parseLabel('DESTINATÁRIO: PEDRO HENRIQUE\nRUA AUGUSTA, 2690\nCERQUEIRA CESAR\n01412-100 SAO PAULOISP'),
    { street: 'Rua Augusta', number: '2690', neighborhood: 'Cerqueira Cesar', city: 'Sao Paulo', state: 'SP', cep: '01412100' });
  check(parseLabel('mess — DIMTOÁO\nDESTINATÁRIO\nCarlos Eduardo Lima\nRua Oscar Freire, 379, Casa 2, Jardim Paulista, São\nPaulo, SP, 01426001\nREMETENTE\nLoja Tal\nRua X, 10, Bairro, Cidade, SP, 01001000'),
    { street: 'Rua Oscar Freire', number: '379', complement: 'Casa 2', neighborhood: 'Jardim Paulista', city: 'São Paulo', state: 'SP', cep: '01426001', recipient: 'Carlos Eduardo Lima' });
});

test('digitado: cidade e UF no fim, sem vírgula', () => {
  let r = parseTyped('Rua das Flores 45 Campinas SP');
  assert.equal(r.street, 'Rua das Flores'); assert.equal(r.number, '45'); assert.equal(r.city, 'Campinas'); assert.equal(r.state, 'SP'); assert.equal(r.neighborhood, '');
  r = parseTyped('Avenida Rio Branco 156, Centro, Rio de Janeiro RJ');
  assert.equal(r.neighborhood, 'Centro'); assert.equal(r.city, 'Rio de Janeiro'); assert.equal(r.state, 'RJ');
  r = parseTyped('Rua Augusta, 500 - Consolação, São Paulo - SP');
  assert.equal(r.neighborhood, 'Consolação'); assert.equal(r.city, 'São Paulo'); assert.equal(r.state, 'SP');
});

