# RotaBip — rota de entregas

App de rota para entregador: **bipa as etiquetas, monta a melhor ordem e guia parada por parada.**
Roda no navegador do celular e pode ser instalado como app (PWA). Não tem servidor próprio nem mensalidade: as paradas ficam guardadas no próprio aparelho.

![Telas do RotaBip](docs/telas.png)

## O que ele faz

**Bipar pacotes (um atrás do outro)**
- A câmera lê o código (barras, QR ou DataMatrix) **e** o texto da etiqueta: rua, número, complemento, bairro, CEP, cidade e destinatário.
- Captura automática quando encontra um código novo: é só ir passando os pacotes. A leitura do endereço roda em segundo plano, sem travar a câmera.
- **Correios:** o DataMatrix já traz CEP e número, então o endereço sai completo pelo CEP.
- **Mercado Livre, Shopee, Amazon, Loggi e outras:** o código identifica o pacote e o texto da etiqueta dá o endereço.
- Etiqueta sem código: botão de captura (ou foto da galeria).
- Pacote repetido avisa "Já bipado". Pacotes para o mesmo endereço entram na mesma parada.
- Se a leitura ficar em dúvida, a parada aparece marcada como "conferir" para você corrigir.

**Digitar, ditar ou colar**
- "Rua Augusta 500", "Av Paulista 1578 - Bela Vista" ou **CEP + número** (ex.: `01310-200 1578`).
- Botão de microfone para ditar.
- Colar uma lista inteira (um endereço por linha).

**Otimizar a rota**
- Usa o tempo real de carro pelas ruas (não linha reta) e um otimizador próprio: resultado exato até 12 paradas; acima disso, heurísticas (2-opt, Or-opt e perturbações) que nos testes ficaram a menos de 0,5% da melhor ordem possível. O otimizador resolve 200 paradas em cerca de 2 segundos (mais o tempo de baixar os trajetos).
- Saída pelo GPS ou de um endereço fixo (depósito, casa); termina na última entrega ou volta para a saída; paradas com prioridade vão primeiro.
- Mostra distância, tempo total, horário previsto de cada parada e quanto a rota ganhou em relação a "ir sempre no mais próximo".
- Nos Ajustes dá para escolher **"Mais perto primeiro"** (vai sempre na parada mais próxima de onde você está) em vez de "Mais rápida".

**Organizar os pacotes no carro**
- "Organizar pacotes": bipa cada pacote e aparece o **número da parada bem grande** (e o app fala o número).

**Entregar**
- Próxima parada com **Navegar** (Google Maps, Waze ou Apple Mapas), **Entregue** / **Não entregue** (com motivo) e **Desfazer**.
- **Conferir** (bipa o pacote para confirmar que é o da parada), **Ligar**, **Pular**, **Reotimizar daqui**.
- Mapa com os pinos numerados. Dá para ajustar um pino na mão, e o app lembra esse local nas próximas vezes.
- Exportar planilha (CSV) e compartilhar a lista da rota.

**Sem internet**
- Depois da primeira abertura, o app abre e lê etiquetas sem internet. Os endereços são localizados quando a internet volta.

## Como colocar no celular

A câmera e o GPS do navegador só funcionam em endereço **https**, então o app precisa ser publicado em algum lugar. Opções gratuitas:

**GitHub Pages**
1. Crie um repositório no GitHub e envie todos os arquivos desta pasta (pode ser pelo botão "Add file → Upload files").
2. Em *Settings → Pages*, escolha *Deploy from a branch*, branch `main`, pasta `/ (root)`.
3. Em um ou dois minutos o app fica em `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

**Netlify (arrastar e soltar)**
1. Entre em app.netlify.com, crie uma conta e vá em *Add new site → Deploy manually*.
2. Arraste esta pasta para a página. Ele gera um link https na hora.

Depois, abra o link no celular:
- **Android (Chrome):** menu ⋮ → *Instalar app* (ou *Adicionar à tela inicial*).
- **iPhone (Safari):** botão Compartilhar → *Adicionar à Tela de Início*.

## Testar no computador

```bash
cd rotabip
python3 -m http.server 8000
# abra http://localhost:8000
```

`localhost` conta como endereço seguro, então câmera e GPS funcionam no computador.

Testes automáticos (leitura de etiquetas e otimizador):

```bash
npm test
```

## Serviços gratuitos usados

| Para quê | Serviço |
|---|---|
| Endereço pelo CEP | ViaCEP e BrasilAPI |
| Posição aproximada do CEP | AwesomeAPI CEP |
| Achar o endereço no mapa | Photon e Nominatim (OpenStreetMap) |
| Tempo de carro entre paradas e desenho da rota | OSRM (servidor de demonstração) |
| Mapa | OpenStreetMap |

Nenhum pede chave nem cadastro, mas todos têm **limite de uso justo**: servem bem para uso pessoal ou poucos entregadores. Para uma frota ou uso comercial, troque por planos pagos ou servidores próprios. Os endereços dos serviços ficam em `js/geo.js` (objeto `API`) e o do mapa em `js/map.js`.

Se o OSRM estiver fora do ar ou sem internet, o app estima os tempos pela distância e avisa ("estimativa").

## Privacidade

- Paradas, fotos das etiquetas e histórico ficam **só no aparelho** (armazenamento do navegador).
- A leitura do texto da etiqueta (OCR) é feita no próprio celular.
- Para localizar e calcular a rota, os endereços (não os nomes dos destinatários) são enviados aos serviços da tabela acima.

## Limitações conhecidas

- Etiqueta amassada, com reflexo ou letra muito pequena pode sair com erro: o app marca "conferir" e você corrige tocando na parada.
- No iPhone, a leitura de códigos usa um leitor em WebAssembly, um pouco mais lento que o leitor nativo do Android.
- O OpenStreetMap nem sempre tem o número das casas. Nesse caso o pino fica na posição do CEP ou da rua (o app mostra "Aproximado") e o botão Navegar usa o endereço completo, para o Google Maps/Waze achar a porta certa.

## Estrutura

```
index.html            telas e estilos
manifest.webmanifest  instalação como app
sw.js                 funcionamento sem internet
js/app.js             telas e fluxos
js/parser.js          leitura dos endereços (texto da etiqueta e DataMatrix dos Correios)
js/solver.js          otimizador de rota (roda em segundo plano via js/solver-worker.js)
js/geo.js             CEP, localização e tempos de trajeto
js/scanner.js         câmera, códigos e leitura de texto
js/map.js             mapa
vendor/               bibliotecas: Leaflet, Tesseract.js + português, leitor ZXing
tests/                testes automáticos
icons/                ícones do app
```

**Ao publicar uma versão nova**, troque o número em `sw.js` (`V`) e em `js/app.js` (`VERSION`) para os celulares baixarem a atualização.

## Licenças das bibliotecas incluídas

- Leaflet: BSD-2-Clause (`vendor/leaflet/LICENSE.txt`)
- Tesseract.js e núcleo: Apache 2.0 (`vendor/tess/LICENSE.txt`)
- Dados de idioma português (tessdata_best): Apache 2.0 (`vendor/tess/lang/LICENSE.txt`)
- barcode-detector e zxing-wasm: MIT; zxing-cpp: Apache 2.0 (`vendor/barcode/`)
- Mapas © colaboradores do OpenStreetMap
