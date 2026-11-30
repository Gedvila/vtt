# RPG Tabletop 3D — Editor de Mapas com Câmera por Gestos (PDI & CG)

Editor de mapas 3D em tabuleiro quadrado (**Tabletop 3D para RPG**) 100% *client-side* construído em **JavaScript puro (ES Modules)** e **Vite**, integrando **Computação Gráfica (Three.js)**, **Processamento Digital de Imagens (OpenCV.js)** e **Visão Computacional com Aprendizado de Máquina (TensorFlow.js)** em tempo real no navegador.

Desenvolvido para a **Atividade N2** das disciplinas de **Processamento Digital de Imagens (PDI)** e **Computação Gráfica (CG)**.

---

## Visão Geral e Ergonomia

O projeto adota uma separação clara de controle para máxima ergonomia durante a criação de cenários de RPG:

- **Mouse + Painel Lateral:** edição completa do mapa (inserir peças com preview fantasma e *snap* automático ao grid, selecionar, redimensionar, mover, girar, recolorir, excluir, ajustar tamanho do tabuleiro e salvar/carregar mapas em JSON).
- **Câmera por Gestos (apenas 1 mão via Webcam):** controle contínuo da câmera 3D (**Orbitar**, **Mover/Pan** e **Zoom**) usando qualquer uma das mãos, deixando a outra mão livre para operar o mouse.
- **Fallback total sem webcam:** caso o usuário negue acesso à câmera ou o dispositivo não possua webcam, o editor continua 100% funcional por mouse e teclado sem erros.

---

## Arquitetura do Pipeline (`Captura -> OpenCV.js -> TensorFlow.js -> Three.js`)

O fluxo de dados é estritamente desacoplado: os módulos em `src/vision/` nunca importam `three`, e os módulos em `src/scene/` nunca importam OpenCV.js ou TensorFlow.js. A comunicação ocorre apenas por canvases 2D, `AppState` (`src/state.js`) e o contrato puro `GestureFrame`.

```mermaid
flowchart LR
    A["Webcam 320x240<br/>(capture.js · espelhada)"] --> B["OpenCV.js (WASM)<br/>(vision/opencv.js · bastidores)"]
    B -->|"pdiOutputCanvas<br/>(Lab+CLAHE + Suavização)"| C["TensorFlow.js (WebGL)<br/>MediaPipeHands Lite (1 mão)<br/>(vision/model.js)"]
    B -->|"displayCanvas<br/>(Câmera limpa ou inspeção)"| P["Prévia PiP 240x180<br/>+ Overlay 21 Landmarks<br/>(ui/hud.js)"]
    C -->|"21 Landmarks [0..1]"| D["Normalização 42D<br/>Translação pulso + Escala<br/>(vision/gestureClassifier.js)"]
    D --> E["Classificador Neural MLP<br/>Dense 64 -> Dropout 0.2 -> Dense 32 -> Softmax 4<br/>(Fallback Geométrico se não calibrado)"]
    E -->|"Confiança >= 0.85<br/>Debounce 5 quadros + EMA + Lerp"| F["GestureFrame<br/>(vision/gestures.js)"]
    F --> G["Controlador Esférico 3D<br/>(scene/cameraController.js)"]
    G --> H["Cena Three.js<br/>OrbitControls + TransformControls + Grid NxN<br/>(scene/scene.js · grid.js · editor.js)"]
```

---

## Técnicas de PDI Aplicadas (OpenCV.js)

O pipeline em `src/vision/opencv.js` executa em segundo plano sobre frames `320×240` (mantendo a prévia limpa para o usuário por padrão, e permitindo inspeção ao vivo de cada etapa pelo painel recolhível **Ajustes Avançados**):

1. **Espaço de Cor CIE L\*a\*b\* + Equalização Adaptativa de Histograma (CLAHE):**
   - Converte o frame `RGBA → RGB → Lab`, separa os canais (`cv.split`) e aplica `CLAHE` exclusivamente no canal de luminância `L` (índice `0`), preservando os canais cromáticos `a*` e `b*` (tom de pele) enquanto normaliza sombras e iluminação irregular antes da inferência da IA.
2. **Filtragem Espacial / Suavização:**
   - Alternável entre **Filtro Gaussiano** (`cv.GaussianBlur`, convolução isotrópica rápida) e **Filtro Bilateral** (`cv.bilateralFilter`, suavização preservadora de bordas), com kernel ímpar ajustável (`3`, `5`, `7` ou `9`). O resultado das etapas 1 e 2 é gravado em `pdiOutputCanvas` e alimenta diretamente o TensorFlow.js.
3. **Detecção de Bordas (Canny):**
   - Converte a imagem suavizada para tons de cinza (`COLOR_RGB2GRAY`) e aplica `cv.Canny` com limiares inferior e superior ajustáveis em tempo real.
4. **Morfologia Matemática:**
   - Aplica `cv.morphologyEx` com elemento estruturante elíptico (`cv.MORPH_ELLIPSE`, kernel `3`, `5` ou `7`) nos modos **Fechamento (`MORPH_CLOSE`)** para fechar lacunas de contorno ou **Abertura (`MORPH_OPEN`)** para remover ruídos isolados.

### Gestão de Memória (Zero Vazamentos)
- **OpenCV.js:** todas as instâncias de `cv.Mat`, `cv.MatVector`, canais extraídos (`labChannels.get(0)`) e `cv.CLAHE` são declaradas antes de um bloco `try` e destruídas incondicionalmente em `finally` com verificação `isDeleted()`.
- **TensorFlow.js:** backend `webgl` inicializado explicitamente, predição da MLP encapsulada em `tf.tidy()`, descarte dos tensores de treino (`xs`, `ys`) em `finally`, trava contra inferências concorrentes e monitoramento contínuo de `tf.memory().numTensors`.
- **Three.js:** geometrias das 5 primitivas cacheadas e compartilhadas; exclusão de peças e redimensionamento do tabuleiro chamam `.dispose()` nos materiais exclusivos e nas geometrias substituídas.

---

## Inteligência Artificial e Calibração Bilateral (TensorFlow.js)

- **Detecção de Mão (`src/vision/model.js`):** `@tensorflow-models/hand-pose-detection` (`MediaPipeHands`, `runtime: 'tfjs'`, `modelType: 'lite'`, `maxHands: 1`) em WebGL com *throttling* configurável (padrão a cada 2 frames).
- **Normalização Geométrica (`src/vision/gestureClassifier.js`):**
  1. **Translação:** subtrai o pulso (`kp[0]`) de todos os 21 landmarks, fixando o pulso em `(0, 0)`.
  2. **Escala:** divide pela maior distância euclidiana ao pulso, mantendo todas as coordenadas no intervalo `[-1, +1]` (invariante à distância da câmera e tamanho da mão).
  3. **Achatamento:** produz um vetor 1D `Float32Array(42)`.
- **Rede Neural MLP (`tf.sequential`):**
  - `Dense(64, activation: 'relu')` → `Dropout(0.2)` → `Dense(32, activation: 'relu')` → `Dense(4, activation: 'softmax')` para as 4 classes (`IDLE`/`NEUTRO`, `ORBIT`, `PAN`, `ZOOM`).
  - Suporta treinamento bilateral no navegador (**200 quadros da mão esquerda + 200 quadros da mão direita** por gesto = 1.600 amostras), salvamento automático em `localstorage://gesture-model`, exportação (`downloads://gesture-model`) e importação de modelo (`.json` + `.bin`) e de dataset JSON.
  - Caso nenhum modelo calibrado esteja carregado, utiliza automaticamente o classificador geométrico determinístico como fallback.
- **Pós-processamento Temporal (`src/vision/gestures.js`):**
  - **Limiar de confiança `0.85`:** predições abaixo de 85% são tratadas como `Neutro`.
  - **Buffer de Debounce (`5` frames consecutivos):** impede trocas bruscas durante transições entre gestos e zera os deltas no primeiro frame confirmado (anti-salto).
  - **Suavização EMA + Lerp:** amortecimento contínuo por interpolação linear nos deltas enviados à câmera.

---

## Recursos de Computação Gráfica (Three.js)

- **Iluminação e Sombras:** 3 fontes de luz (`HemisphereLight`, `DirectionalLight` principal com mapa de sombra `2048×2048` `PCFSoftShadowMap` e `DirectionalLight` de preenchimento).
- **5 Primitivas Puras (`src/scene/blocks.js`):**
  - `Cubo` (`1.0 × 1.0 × 1.0`)
  - `Paralelepípedo` (`2.0 × 1.0 × 1.0`)
  - `Retângulo / Plataforma` (`2.0 × 0.25 × 1.0`)
  - `Esfera` (`1.0 × 1.0 × 1.0`)
  - `Arco` (`2.0 × 1.8 × 0.6`, gerado via `THREE.ExtrudeGeometry` de `THREE.Shape` com vão semicircular centralizado)
- **Tabuleiro Quadrado Dinâmico (`src/scene/grid.js`):** redimensionável em tempo real entre `8×8` e `32×32` com `THREE.CanvasTexture` procedural, `THREE.Raycaster`, preview fantasma semitransparente e *snap* automático para inserção, movimentação, redimensionamento, rotação e mudança de tamanho do tabuleiro (mantendo todas as peças apoiadas em `y = 0`).
- **Edição Bidirecional (`src/scene/editor.js` + `src/ui/sidebar.js`):** `TransformControls` (modos Tamanho e Mover no plano XZ) + `THREE.BoxHelper`, bloqueando automaticamente `OrbitControls` e gestos durante o arraste, sincronizado em tempo real com os sliders X/Y/Z, giro e paleta de 8 cores RPG.
- **Persistência (`src/storage/mapSerializer.js`):** exportação/importação de mapas no Schema JSON `v1.0` com validação estrita e salvamento automático em `localStorage` (debounce de 400ms).

---

## Manual de Gestos (1 Mão) e Atalhos

### Gestos de Câmera
| Gesto (Mão Esquerda ou Direita) | Postura | Ação na Câmera 3D |
| :--- | :--- | :--- |
| **Orbitar** (`ORBIT`) | Punho fechado | Rotaciona azimute e elevação ao redor do tabuleiro |
| **Mover Mapa** (`PAN`) | Palma totalmente aberta (4 dedos estendidos) | Desloca o foco da câmera no plano XZ do tabuleiro |
| **Zoom** (`ZOOM`) | Pinça (polegar + indicador abrindo/fechando, demais dobrados) | Aproxima (abrir pinça) ou afasta (fechar pinça) a câmera |
| **Neutro** (`IDLE`) | Mão ausente, relaxada ou confiança `< 85%` | Mantém a câmera parada |

### Calibração Bilateral (Opcional / Recomendada)
1. Clique em **Calibrar** no HUD superior central.
2. Para cada um dos 4 gestos (**Neutro**, **Orbitar**, **Mover** e **Zoom**), grave **200 quadros com a mão esquerda** e **200 quadros com a mão direita**, variando levemente ângulo e distância.
3. Clique em **Treinar Reconhecimento** e aguarde a conclusão (o modelo é ativado automaticamente e salvo no navegador).
4. Opcionalmente, use **Exportar Modelo** para baixar `gesture-model.json` + `gesture-model.weights.bin` (você pode colocá-los em `public/models/gesture-model/model.json` para carregamento automático no deploy estático) e **Exportar Amostras** para guardar o dataset em JSON.

### Atalhos de Teclado
| Tecla | Ação |
| :---: | :--- |
| `1` | Ferramenta **Inserir** |
| `2` | Ferramenta **Editar** (selecionar, redimensionar, mover) |
| `3` | Ferramenta **Excluir** |
| `R` | Girar peça em `+90°` (preview no modo Inserir ou peça selecionada no modo Editar) |
| `Delete` / `Backspace` | Excluir peça selecionada (modo Editar) |
| `G` | Pausar / Ativar controle de câmera por gestos |
| `Esc` | Limpar seleção atual ou fechar o painel de calibração |

---

## Estrutura do Projeto

```text
.
├── index.html                        # Estrutura base: viewport 3D, painel lateral, HUD, calibração e PiP
├── package.json                      # Dependências e scripts Vite (dev, build, preview)
├── vite.config.js                    # Configuração Vite (base relativa './' e divisão de chunks)
├── public/
│   └── .gitkeep                      # Pasta estática (ex.: modelos pré-treinados em public/models/)
└── src/
    ├── main.js                       # Bootstrap assíncrono, orquestração e renderer.setAnimationLoop
    ├── state.js                      # Estado centralizado (AppState) e EventEmitter (pub/sub)
    ├── capture.js                    # Captura da webcam 320x240 espelhada com fallback limpo
    ├── style.css                     # Tema dark translúcido e layout responsivo
    ├── vision/                       # Camada isolada de PDI e IA (sem imports de Three.js)
    │   ├── opencv.js                 # Pipeline OpenCV.js (Lab+CLAHE, Blur, Canny, Morfologia) com try/finally
    │   ├── model.js                  # TensorFlow.js (WebGL) + Hand Pose Detection Lite (1 mão)
    │   ├── gestureClassifier.js      # Normalização geométrica 42D, MLP tf.sequential, treino e persistência
    │   └── gestures.js               # Máquina de estados, confiança 0.85, debounce, EMA e lerp
    ├── scene/                        # Camada isolada de CG (sem imports de OpenCV/TF.js)
    │   ├── scene.js                  # WebGLRenderer, PerspectiveCamera, 3 luzes, sombras e OrbitControls
    │   ├── grid.js                   # Grid quadrado dinâmico (8x8 a 32x32), CanvasTexture, Raycaster e ghost
    │   ├── blocks.js                 # Fábrica das 5 primitivas puras, cache de geometrias e snap unificado
    │   ├── editor.js                 # Ferramentas insert/edit/delete, TransformControls e sincronização
    │   └── cameraController.js       # Controle esférico de câmera sincronizado com OrbitControls
    ├── storage/
    │   └── mapSerializer.js          # Schema JSON v1.0, validação estrita, exportar/importar e localStorage
    └── ui/
        ├── sidebar.js                # Painel lateral (ferramentas, peças, propriedades, tamanho e arquivos)
        ├── hud.js                    # HUD superior central de gestos e desenho dos 21 keypoints no PiP
        ├── calibrationPanel.js       # Painel recolhível de coleta bilateral (200+200) e treino no navegador
        └── debugPanel.js             # Painel recolhível lil-gui (ajustes de imagem, gestos, cena e telemetria)
```

---

## Como Executar Localmente

### Pré-requisitos
- Node.js `>= 18` e `npm`
- Navegador moderno com suporte a WebGL (e webcam opcional para os gestos)

### Instalação e Desenvolvimento
```sh
npm install
npm run dev
```

Acesse o endereço exibido no terminal (padrão `http://localhost:5173`).

### Build de Produção e Preview
```sh
npm run build
npm run preview
```

---

## Deploy Estático

O projeto já está configurado em `vite.config.js` com `base: './'`, permitindo publicação direta dos arquivos gerados em `dist/` em serviços estáticos como **GitHub Pages**, **Vercel** ou **Netlify** (lembrando que o acesso à webcam no navegador exige HTTPS ou `localhost`).

- **Link de Deploy:** _(adicione aqui a URL pública após publicar o diretório `dist/`)_

---

## Declaração de Uso de Ferramentas de Inteligência Artificial

Em conformidade com as diretrizes da disciplina, declara-se explicitamente o uso das seguintes ferramentas de IA:

1. **IA embarcada na aplicação (runtime):**
   - **TensorFlow.js** (`@tensorflow/tfjs`) e **MediaPipe Hands** (`@tensorflow-models/hand-pose-detection`) executados localmente no navegador (WebGL) para detecção dos 21 landmarks da mão e classificação neural leve (MLP) dos gestos de controle de câmera.
2. **IA assistiva no desenvolvimento:**
   - **Antigravity (Google DeepMind)** utilizado como assistente de engenharia de software para estruturação modular incremental (Marcos 1 a 5), revisão de gestão de memória (OpenCV.js / TensorFlow.js / Three.js), refinamento do classificador neural MLP e redação da documentação técnica, sob direção, validação e testes contínuos do autor.
