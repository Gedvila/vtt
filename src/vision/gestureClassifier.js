import * as tf from '@tensorflow/tfjs';

/**
 * Normalização geométrica dos 21 landmarks da mão e Classificador Neural Leve (MLP)
 * em TensorFlow.js (camada src/vision/, 100% desacoplada de Three.js).
 *
 * Classes ordenadas (saída softmax de 4 neurônios):
 *   0 -> 'IDLE'  (NEUTRO)
 *   1 -> 'ORBIT' (Punho / Orbitar)
 *   2 -> 'PAN'   (Palma / Mover Mapa)
 *   3 -> 'ZOOM'  (Pinça / Zoom)
 */

export const GESTURE_CLASSES = ['IDLE', 'ORBIT', 'PAN', 'ZOOM'];
export const LANDMARK_VECTOR_SIZE = 42; // 21 pontos * 2 coordenadas (x, y)
export const MIN_TRAINING_FRAMES_PER_HAND = 200;

const LOCAL_MODEL_STORAGE_URL = 'localstorage://gesture-model';
const DEFAULT_STATIC_MODEL_URL = './models/gesture-model/model.json';

/**
 * Normalização Geométrica dos Landmarks (Pré-processamento):
 *
 * 1. Invariância à Translação:
 *    Subtrai as coordenadas do pulso (ponto 0) de todos os 21 landmarks:
 *      (dx_i, dy_i) = (x_i - x_0, y_i - y_0)
 *    Isso fixa o pulso exatamente na origem (0, 0), tornando o classificador
 *    independente da posição onde a mão aparece no quadro da câmera.
 *
 * 2. Invariância à Escala (Tamanho da mão / Distância da câmera):
 *    Calcula a maior distância euclidiana absoluta em relação ao pulso:
 *      scale = max_{i=0..20} sqrt(dx_i^2 + dy_i^2)
 *    Divide todas as coordenadas por `scale`, projetando todos os pontos no
 *    disco unitário [-1, +1] — ideal para estabilidade numérica em redes densas ReLU.
 *
 * 3. Achatamento (Flattening):
 *    Converte os 21 pares (x, y) em um vetor 1D Float32Array de 42 posições:
 *      [x0, y0, x1, y1, ..., x20, y20]
 */
export function normalizeLandmarks(keypoints) {
  if (!Array.isArray(keypoints) || keypoints.length < 21) {
    return null;
  }

  const wrist = keypoints[0];
  if (!wrist || !Number.isFinite(wrist.x) || !Number.isFinite(wrist.y)) {
    return null;
  }

  const translated = new Float32Array(LANDMARK_VECTOR_SIZE);
  let maxDist = 0;

  for (let i = 0; i < 21; i += 1) {
    const pt = keypoints[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return null;
    }

    const dx = pt.x - wrist.x;
    const dy = pt.y - wrist.y;
    translated[i * 2] = dx;
    translated[i * 2 + 1] = dy;

    const d = Math.hypot(dx, dy);
    if (d > maxDist) {
      maxDist = d;
    }
  }

  // Rejeita mão degenerada ou sem área geométrica válida
  if (maxDist < 1e-4) {
    return null;
  }

  for (let i = 0; i < LANDMARK_VECTOR_SIZE; i += 1) {
    translated[i] /= maxDist;
  }

  return translated;
}

/**
 * Constrói a arquitetura MLP leve (tf.sequential) para classificação de gestos:
 * - Entrada: vetor 1D de 42 coordenadas normalizadas (21 pontos x, y).
 * - Camada Oculta 1: Dense(64, ReLU) — aprende relações angulares e distâncias entre dedos.
 * - Regularização: Dropout(0.2) — desativa 20% dos neurônios no treino para evitar overfitting.
 * - Camada Oculta 2: Dense(32, ReLU) — combina os padrões geométricos em representações de postura.
 * - Saída: Dense(4, Softmax) — distribui probabilidades somando 1.0 entre NEUTRO, ORBIT, PAN e ZOOM.
 */
export function createGestureMlpModel() {
  const model = tf.sequential({ name: 'rpg_gesture_mlp' });

  model.add(
    tf.layers.dense({
      inputShape: [LANDMARK_VECTOR_SIZE],
      units: 64,
      activation: 'relu',
      kernelInitializer: 'heNormal',
      name: 'hidden_dense_64'
    })
  );

  model.add(
    tf.layers.dropout({
      rate: 0.2,
      name: 'regularization_dropout'
    })
  );

  model.add(
    tf.layers.dense({
      units: 32,
      activation: 'relu',
      kernelInitializer: 'heNormal',
      name: 'hidden_dense_32'
    })
  );

  model.add(
    tf.layers.dense({
      units: GESTURE_CLASSES.length,
      activation: 'softmax',
      name: 'output_softmax_4'
    })
  );

  model.compile({
    optimizer: tf.train.adam(0.003),
    loss: 'categoricalCrossentropy',
    metrics: ['accuracy']
  });

  return model;
}

function validateModelShapes(loadedModel) {
  const inputShape = loadedModel?.inputs?.[0]?.shape;
  const outputShape = loadedModel?.outputs?.[0]?.shape;
  const validInput = Array.isArray(inputShape) && inputShape[inputShape.length - 1] === LANDMARK_VECTOR_SIZE;
  const validOutput = Array.isArray(outputShape) && outputShape[outputShape.length - 1] === GESTURE_CLASSES.length;
  return validInput && validOutput;
}

function shufflePairsInPlace(items) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
}

/**
 * Cria o gerenciador do classificador neural MLP (carregamento, inferência com tf.tidy,
 * treinamento com model.fit, exportação/importação de modelo e dataset JSON).
 */
export function createGestureClassifier() {
  let model = null;
  let modelSource = null; // 'localstorage' | 'static' | 'trained' | 'imported' | null
  let isTraining = false;

  function setActiveModel(nextModel, source) {
    if (model && model !== nextModel) {
      model.dispose();
    }
    model = nextModel;
    modelSource = source;
  }

  /**
   * Tenta carregar automaticamente um modelo pré-salvo:
   * 1. Primeiro verifica o armazenamento local do navegador (localstorage://gesture-model).
   * 2. Caso não exista, verifica se há um modelo estático em public/models/gesture-model/model.json.
   */
  async function tryLoadSavedModel(staticUrl = DEFAULT_STATIC_MODEL_URL) {
    // 1. Tenta localStorage do TF.js
    try {
      const savedModels = await tf.io.listModels();
      if (savedModels[LOCAL_MODEL_STORAGE_URL]) {
        const loaded = await tf.loadLayersModel(LOCAL_MODEL_STORAGE_URL);
        if (validateModelShapes(loaded)) {
          setActiveModel(loaded, 'localstorage');
          return { loaded: true, source: 'localstorage' };
        }
        loaded.dispose();
      }
    } catch (err) {
      console.warn('[gestureClassifier] Falha ao verificar modelo no armazenamento local:', err);
    }

    // 2. Tenta arquivo estático pré-salvo (verifica antes para evitar erro 404 ruidoso)
    if (staticUrl) {
      try {
        const probe = await fetch(staticUrl, { method: 'GET' });
        const contentType = probe.headers.get('content-type') || '';
        if (probe.ok && contentType.includes('json')) {
          const loaded = await tf.loadLayersModel(staticUrl);
          if (validateModelShapes(loaded)) {
            setActiveModel(loaded, 'static');
            return { loaded: true, source: 'static' };
          }
          loaded.dispose();
        }
      } catch {
        // Ausência de modelo estático é esperada quando o usuário ainda não exportou para public/
      }
    }

    return { loaded: false, source: null };
  }

  /**
   * Executa inferência na MLP sobre o vetor normalizado de 42 posições dentro de tf.tidy()
   * (zero vazamento de tensores). Aplica o limiar de confiança (padrão 0.85): predições
   * com probabilidade máxima inferior ao limiar são tratadas como IDLE (NEUTRO).
   */
  function predict(keypointsOrVector, confidenceThreshold = 0.85) {
    if (!model || isTraining) {
      return null;
    }

    const vector =
      keypointsOrVector instanceof Float32Array && keypointsOrVector.length === LANDMARK_VECTOR_SIZE
        ? keypointsOrVector
        : normalizeLandmarks(keypointsOrVector);

    if (!vector) {
      return {
        state: 'IDLE',
        rawClass: 'IDLE',
        confidence: 0,
        passedThreshold: false,
        probabilities: [1, 0, 0, 0]
      };
    }

    const probabilities = tf.tidy(() => {
      const inputTensor = tf.tensor2d(vector, [1, LANDMARK_VECTOR_SIZE]);
      const prediction = model.predict(inputTensor);
      return Array.from(prediction.dataSync());
    });

    let bestIndex = 0;
    let maxProb = probabilities[0] ?? 0;
    for (let i = 1; i < probabilities.length; i += 1) {
      if (probabilities[i] > maxProb) {
        maxProb = probabilities[i];
        bestIndex = i;
      }
    }

    const rawClass = GESTURE_CLASSES[bestIndex] || 'IDLE';
    const passedThreshold = maxProb >= confidenceThreshold;
    const state = passedThreshold ? rawClass : 'IDLE';

    return {
      state,
      rawClass,
      confidence: maxProb,
      passedThreshold,
      probabilities
    };
  }

  /**
   * Treina uma nova MLP no navegador a partir do dataset bilateral coletado:
   *   { IDLE: { left: [...], right: [...] }, ORBIT: ..., PAN: ..., ZOOM: ... }
   * Treinar com 200 amostras da mão esquerda e 200 da mão direita por gesto
   * permite que a rede aprenda a simetria horizontal (+x / -x) dos landmarks
   * normalizados para reconhecer qualquer uma das mãos com alta precisão.
   * Garante liberação incondicional dos tensores de treino em finally.
   */
  async function train(datasetByClass, options = {}) {
    if (isTraining) {
      throw new Error('Já existe um treinamento em andamento.');
    }

    const requestedPerHand = Number(
      options.framesPerHand ?? options.minPerHand ?? MIN_TRAINING_FRAMES_PER_HAND
    );
    const framesPerHand = Math.max(
      MIN_TRAINING_FRAMES_PER_HAND,
      Number.isFinite(requestedPerHand) ? Math.round(requestedPerHand) : MIN_TRAINING_FRAMES_PER_HAND
    );
    const epochs = options.epochs ?? 40;
    const batchSize = options.batchSize ?? 32;
    const onEpochEnd = options.onEpochEnd;

    const pairs = [];
    for (let classIdx = 0; classIdx < GESTURE_CLASSES.length; classIdx += 1) {
      const className = GESTURE_CLASSES[classIdx];
      const entry = datasetByClass?.[className];

      let leftSamples = [];
      let rightSamples = [];

      if (Array.isArray(entry)) {
        // Retrocompatibilidade com dataset plano
        leftSamples = entry;
      } else if (entry && typeof entry === 'object') {
        leftSamples = Array.isArray(entry.left) ? entry.left : [];
        rightSamples = Array.isArray(entry.right) ? entry.right : [];

        if (leftSamples.length < framesPerHand || rightSamples.length < framesPerHand) {
          throw new Error(
            `Colete ao menos ${framesPerHand} quadros para a mão esquerda e ${framesPerHand} para a mão direita em todos os gestos.`
          );
        }
        // Usa exatamente a quantidade configurada por mão para balancear todos os treinamentos
        leftSamples = leftSamples.slice(0, framesPerHand);
        rightSamples = rightSamples.slice(0, framesPerHand);
      } else {
        throw new Error(`Amostras ausentes para o gesto ${className}.`);
      }

      for (const vec of leftSamples) {
        if (vec && vec.length === LANDMARK_VECTOR_SIZE) {
          pairs.push({ vec, label: classIdx });
        }
      }
      for (const vec of rightSamples) {
        if (vec && vec.length === LANDMARK_VECTOR_SIZE) {
          pairs.push({ vec, label: classIdx });
        }
      }
    }

    // Embaralhamento prévio para balancear treino e conjunto de validação (validationSplit)
    shufflePairsInPlace(pairs);

    const totalSamples = pairs.length;
    const flatFeatures = new Float32Array(totalSamples * LANDMARK_VECTOR_SIZE);
    const labelIndices = new Int32Array(totalSamples);

    for (let i = 0; i < totalSamples; i += 1) {
      flatFeatures.set(pairs[i].vec, i * LANDMARK_VECTOR_SIZE);
      labelIndices[i] = pairs[i].label;
    }

    isTraining = true;
    let xs = null;
    let labelTensor = null;
    let ys = null;
    let nextModel = null;

    try {
      await tf.ready();
      xs = tf.tensor2d(flatFeatures, [totalSamples, LANDMARK_VECTOR_SIZE]);
      labelTensor = tf.tensor1d(labelIndices, 'int32');
      ys = tf.oneHot(labelTensor, GESTURE_CLASSES.length);

      nextModel = createGestureMlpModel();

      const history = await nextModel.fit(xs, ys, {
        epochs,
        batchSize,
        validationSplit: 0.15,
        shuffle: true,
        callbacks: {
          onEpochEnd: async (epoch, logs) => {
            const loss = Number(logs?.loss ?? 0);
            const acc = Number(logs?.acc ?? logs?.accuracy ?? 0);
            const valLoss = Number(logs?.val_loss ?? loss);
            const valAcc = Number(logs?.val_acc ?? logs?.val_accuracy ?? acc);

            console.log(
              `[Calibração MLP] Época ${epoch + 1}/${epochs} | loss: ${loss.toFixed(4)} | acc: ${(acc * 100).toFixed(1)}% | val_acc: ${(valAcc * 100).toFixed(1)}%`
            );

            onEpochEnd?.({
              epoch: epoch + 1,
              totalEpochs: epochs,
              loss,
              accuracy: acc,
              valLoss,
              valAccuracy: valAcc
            });

            // Cede controle ao loop de UI do navegador a cada época
            await tf.nextFrame();
          }
        }
      });

      setActiveModel(nextModel, 'trained');
      nextModel = null; // Propriedade transferida para o classificador

      // Persiste automaticamente no navegador para reutilização ao recarregar a página
      try {
        await model.save(LOCAL_MODEL_STORAGE_URL);
      } catch (saveErr) {
        console.warn('[gestureClassifier] Não foi possível salvar o modelo localmente:', saveErr);
      }

      const lastLossArr = history.history.loss || [];
      const lastAccArr = history.history.acc || history.history.accuracy || [];
      const lastValAccArr = history.history.val_acc || history.history.val_accuracy || [];

      return {
        totalSamples,
        loss: Number(lastLossArr[lastLossArr.length - 1] ?? 0),
        accuracy: Number(lastAccArr[lastAccArr.length - 1] ?? 0),
        valAccuracy: Number(lastValAccArr[lastValAccArr.length - 1] ?? 0)
      };
    } catch (err) {
      if (nextModel) {
        nextModel.dispose();
      }
      throw err;
    } finally {
      if (xs) xs.dispose();
      if (labelTensor) labelTensor.dispose();
      if (ys) ys.dispose();
      isTraining = false;
    }
  }

  /**
   * Exporta o modelo treinado como download (gesture-model.json + gesture-model.weights.bin).
   */
  async function exportModel() {
    if (!model) {
      throw new Error('Nenhum modelo calibrado disponível para exportar.');
    }
    await model.save('downloads://gesture-model');
  }

  /**
   * Carrega um modelo previamente exportado a partir dos arquivos selecionados (.json + .bin).
   */
  async function loadModelFromFiles(fileList) {
    const files = Array.from(fileList || []);
    const jsonFile = files.find((f) => f.name.endsWith('.json'));
    const weightFiles = files.filter((f) => f.name.endsWith('.bin'));

    if (!jsonFile || weightFiles.length === 0) {
      throw new Error('Selecione juntos o arquivo .json e o arquivo de pesos (.bin) do modelo.');
    }

    const loaded = await tf.loadLayersModel(tf.io.browserFiles([jsonFile, ...weightFiles]));
    if (!validateModelShapes(loaded)) {
      loaded.dispose();
      throw new Error('O arquivo selecionado não é um modelo compatível com os 4 gestos.');
    }

    setActiveModel(loaded, 'imported');
    try {
      await model.save(LOCAL_MODEL_STORAGE_URL);
    } catch {
      // Opcional: segue ativo em memória mesmo se localStorage estiver cheio
    }
    return { loaded: true, source: 'imported' };
  }

  /**
   * Remove o modelo calibrado e retorna para o classificador geométrico padrão.
   */
  async function clearSavedModel() {
    if (model) {
      model.dispose();
      model = null;
      modelSource = null;
    }
    try {
      await tf.io.removeModel(LOCAL_MODEL_STORAGE_URL);
    } catch {
      // Ignora caso não exista modelo salvo no localStorage
    }
  }

  function dispose() {
    if (model) {
      model.dispose();
      model = null;
      modelSource = null;
    }
  }

  return {
    isReady: () => Boolean(model),
    isTraining: () => isTraining,
    getSource: () => modelSource,
    tryLoadSavedModel,
    predict,
    train,
    exportModel,
    loadModelFromFiles,
    clearSavedModel,
    dispose
  };
}

/**
 * Exporta o dataset bilateral (mão esquerda + mão direita) em formato JSON para reutilização.
 */
export function exportDatasetJson(
  datasetByClass,
  filename = 'gesture-dataset.json',
  targetPerHand = MIN_TRAINING_FRAMES_PER_HAND
) {
  const serializedSamples = {};
  let totalCount = 0;

  for (const cls of GESTURE_CLASSES) {
    const entry = datasetByClass?.[cls];
    const leftList = Array.isArray(entry?.left) ? entry.left : [];
    const rightList = Array.isArray(entry?.right) ? entry.right : [];

    serializedSamples[cls] = {
      left: leftList.map((vec) => Array.from(vec, (v) => Math.round(v * 100000) / 100000)),
      right: rightList.map((vec) => Array.from(vec, (v) => Math.round(v * 100000) / 100000))
    };
    totalCount += leftList.length + rightList.length;
  }

  const payload = {
    version: '2.0',
    vectorSize: LANDMARK_VECTOR_SIZE,
    targetPerHand: Math.max(MIN_TRAINING_FRAMES_PER_HAND, Math.round(Number(targetPerHand) || MIN_TRAINING_FRAMES_PER_HAND)),
    classes: GESTURE_CLASSES,
    createdAt: new Date().toISOString(),
    totalSamples: totalCount,
    samples: serializedSamples
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8'
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename.endsWith('.json') ? filename : `${filename}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return payload;
}

function isValidVector(item) {
  return (
    Array.isArray(item) &&
    item.length === LANDMARK_VECTOR_SIZE &&
    item.every((v) => typeof v === 'number' && Number.isFinite(v))
  );
}

/**
 * Lê e valida um arquivo JSON de dataset de gestos (suporta formato bilateral v2.0 e legado v1.0).
 */
export async function importDatasetJson(file) {
  if (!file) {
    throw new Error('Nenhum arquivo de amostras selecionado.');
  }

  const text = await file.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Arquivo de amostras inválido ou corrompido.');
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.samples || typeof parsed.samples !== 'object') {
    throw new Error('Estrutura de amostras inválida.');
  }

  const imported = {
    IDLE: { left: [], right: [] },
    ORBIT: { left: [], right: [] },
    PAN: { left: [], right: [] },
    ZOOM: { left: [], right: [] }
  };
  let total = 0;

  for (const cls of GESTURE_CLASSES) {
    const rawEntry = parsed.samples[cls];
    if (Array.isArray(rawEntry)) {
      // Compatibilidade com v1.0 (lista única)
      for (const item of rawEntry) {
        if (isValidVector(item)) {
          imported[cls].right.push(new Float32Array(item));
          total += 1;
        }
      }
    } else if (rawEntry && typeof rawEntry === 'object') {
      const leftArr = Array.isArray(rawEntry.left) ? rawEntry.left : [];
      const rightArr = Array.isArray(rawEntry.right) ? rawEntry.right : [];

      for (const item of leftArr) {
        if (isValidVector(item)) {
          imported[cls].left.push(new Float32Array(item));
          total += 1;
        }
      }
      for (const item of rightArr) {
        if (isValidVector(item)) {
          imported[cls].right.push(new Float32Array(item));
          total += 1;
        }
      }
    }
  }

  if (total === 0) {
    throw new Error('Nenhuma amostra válida encontrada no arquivo.');
  }

  return { samples: imported, total };
}
