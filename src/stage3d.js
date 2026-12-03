/**
 * Optional 3D stage (glTF/GLB). This is deliberately a spike: it renders a
 * model, finds idle/talk clips, and drives a mouth morph target when present.
 * MMD cannot export models itself, so the model has to come from a
 * game-asset -> FBX -> Blender -> glTF pipeline.
 */

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MMDLoader } from "three/examples/jsm/loaders/MMDLoader.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";

const MOUTH_NAMES = ["mouthOpen", "mouth_open", "jawOpen", "jaw_open", "A", "aa", "Fcl_MTH_A"];

function findClip(clips, pattern) {
  return clips.find((clip) => pattern.test(clip.name)) ?? null;
}

function findMouth(root) {
  let found = null;
  root.traverse((object) => {
    if (found || !object.isMesh || !object.morphTargetDictionary) return;
    for (const name of MOUTH_NAMES) {
      if (name in object.morphTargetDictionary) {
        found = { mesh: object, index: object.morphTargetDictionary[name] };
        return;
      }
    }
    const keys = Object.keys(object.morphTargetDictionary);
    const fuzzy = keys.find((key) => /mouth|jaw/i.test(key));
    if (fuzzy) found = { mesh: object, index: object.morphTargetDictionary[fuzzy] };
  });
  return found;
}

export function createStage3D(canvas, { modelUrl, onError, onReady } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 100);
  camera.position.set(0, 1.05, 4.9);
  camera.lookAt(0, 0.88, 0);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x8899aa, 2.2);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff4e6, 2.4);
  key.position.set(2.5, 4, 3);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffd6e8, 1.2);
  rim.position.set(-2, 2.5, -2);
  scene.add(rim);

  const group = new THREE.Group();
  scene.add(group);

  let mixer = null;
  let idleAction = null;
  let talkAction = null;
  let current = null;
  let mouth = null;
  let mouthValue = 0;
  let speaking = false;
  let disposed = false;
  let frame = 0;
  let modelRoot = null;
  let baseYaw = 0;
  const clock = new THREE.Clock();

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  function fadeTo(action) {
    if (!action || current === action) return;
    action.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).fadeIn(0.25).play();
    if (current) current.fadeOut(0.25);
    current = action;
  }

  function setSpeaking(next) {
    speaking = Boolean(next);
    if (mixer) fadeTo(speaking && talkAction ? talkAction : idleAction);
  }

  function setMouth(level) {
    mouthValue = Math.max(0, Math.min(1, Number(level) || 0));
    if (mouth && mouth.mesh.morphTargetInfluences) {
      const value = Math.min(1, mouthValue * 1.25);
      mouth.mesh.morphTargetInfluences[mouth.index] = value;
    }
  }

  new GLTFLoader().load(modelUrl, (gltf) => {
    if (disposed) return;
    modelRoot = gltf.scene;
    group.add(modelRoot);

    modelRoot.traverse((object) => {
      if (object.isMesh) {
        object.castShadow = false;
        object.receiveShadow = false;
        object.frustumCulled = false;
      }
    });

    const box = new THREE.Box3().setFromObject(modelRoot);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const height = Math.max(size.y, 0.001);
    const scale = 1.7 / height;
    modelRoot.scale.setScalar(scale);
    box.setFromObject(modelRoot);
    const scaledCenter = box.getCenter(new THREE.Vector3());
    modelRoot.position.x -= scaledCenter.x;
    modelRoot.position.z -= scaledCenter.z;
    modelRoot.position.y -= box.min.y;

    baseYaw = Math.atan2(scaledCenter.x - camera.position.x, scaledCenter.z - camera.position.z);
    modelRoot.rotation.y = baseYaw;

    mouth = findMouth(modelRoot);
    mixer = new THREE.AnimationMixer(modelRoot);
    if (gltf.animations && gltf.animations.length) {
      const idleClip = findClip(gltf.animations, /idle|stand|breath|wait/i) ?? gltf.animations[0];
      const talkClip = findClip(gltf.animations, /talk|speak|voice|mouth/i) ?? idleClip;
      idleAction = idleClip ? mixer.clipAction(idleClip) : null;
      talkAction = talkClip ? mixer.clipAction(talkClip) : null;
      if (idleAction) {
        idleAction.reset().play();
        current = idleAction;
      }
    }
    onReady?.({ animations: gltf.animations?.map((clip) => clip.name) ?? [], hasMouth: Boolean(mouth) });
  }, undefined, (error) => {
    if (disposed) return;
    onError?.(error instanceof Error ? error.message : "The 3D model could not be loaded.");
  });

  function loop() {
    if (disposed) return;
    frame = requestAnimationFrame(loop);
    const delta = Math.min(0.05, clock.getDelta());
    if (mixer) mixer.update(delta);
    if (!mixer && modelRoot) {
      const t = clock.elapsedTime;
      modelRoot.position.y += Math.sin(t * 1.8) * 0.0006;
      if (speaking) modelRoot.rotation.z = Math.sin(t * 9) * 0.006 * mouthValue;
    }
    renderer.render(scene, camera);
  }
  loop();

  return {
    setSpeaking,
    setMouth,
    setYaw(offset) {
      if (modelRoot) modelRoot.rotation.y = baseYaw + Number(offset || 0);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      mixer?.stopAllAction();
      scene.traverse((object) => {
        if (object.isMesh) {
          object.geometry?.dispose?.();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) {
            if (!material) continue;
            for (const value of Object.values(material)) {
              if (value && value.isTexture) value.dispose();
            }
            material.dispose?.();
          }
        }
      });
      renderer.dispose();
    },
  };
}


/* ------------------------------------------------------------------ MMD */

const MMD_MOUTH_NAMES = ["あ", "mouthOpen", "mouth_open", "jawOpen", "A", "aa"];

function findMmdMouth(mesh) {
  const dict = mesh.morphTargetDictionary || {};
  for (const name of MMD_MOUTH_NAMES) {
    if (name in dict) return { mesh, index: dict[name] };
  }
  const key = Object.keys(dict).find((name) => /mouth|jaw|あ/i.test(name));
  return key ? { mesh, index: dict[key] } : null;
}

/**
 * MMD/PMX stage. MMD exports PMX + VMD, which three.js can load with
 * textures mapped from the imported folder.
 */
export function createMmdStage(canvas, { modelUrl, vmdUrl, textureMap = {}, onError, onReady } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 200);
  camera.position.set(0, 1.1, 4.9);
  camera.lookAt(0, 0.9, 0);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 2.1));
  const key = new THREE.DirectionalLight(0xfff4e6, 2.3);
  key.position.set(2.5, 4, 3);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffd6e8, 1.1);
  rim.position.set(-2, 2.5, -2);
  scene.add(rim);

  const group = new THREE.Group();
  scene.add(group);

  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    const base = decodeURIComponent(String(url).split(/[\\/]/).pop() || "").toLowerCase();
    return textureMap[base] || url;
  });

  let mixer = null;
  let mesh = null;
  let mouth = null;
  let speaking = false;
  let level = 0;
  let disposed = false;
  let frame = 0;
  let baseYaw = 0;
  const clock = new THREE.Clock();

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  function setSpeaking(next) {
    speaking = Boolean(next);
  }
  function setMouth(value) {
    level = Math.max(0, Math.min(1, Number(value) || 0));
    if (mouth?.mesh?.morphTargetInfluences) {
      mouth.mesh.morphTargetInfluences[mouth.index] = Math.min(1, level * 1.2);
    }
  }

  const loader = new MMDLoader(manager);
  loader.load(modelUrl, (loaded) => {
    if (disposed) return;
    mesh = loaded;
    group.add(mesh);

    const box = new THREE.Box3().setFromObject(mesh);
    const size = box.getSize(new THREE.Vector3());
    const height = Math.max(size.y, 0.001);
    const scale = 1.7 / height;
    mesh.scale.setScalar(scale);
    box.setFromObject(mesh);
    const center = box.getCenter(new THREE.Vector3());
    mesh.position.x -= center.x;
    mesh.position.z -= center.z;
    mesh.position.y -= box.min.y;
    // MMD models conventionally face -Z; turn them toward the +Z camera.
    baseYaw = Math.PI + Math.atan2(center.x - camera.position.x, center.z - camera.position.z);
    mesh.rotation.y = baseYaw;

    const dict = {};
    const morphs = mesh.geometry?.morphTargets || [];
    morphs.forEach((morph, index) => { dict[morph.name] = index; });
    mesh.morphTargetDictionary = dict;
    if (!mesh.morphTargetInfluences) mesh.morphTargetInfluences = new Array(morphs.length).fill(0);
    mouth = findMmdMouth(mesh);

    mixer = new THREE.AnimationMixer(mesh);
    const vmd = vmdUrl
      ? loader.loadAnimation(vmdUrl, mesh, (clip) => {
        const action = mixer.clipAction(clip);
        action.setLoop(THREE.LoopRepeat, Infinity).play();
        mixer.update(0);
      }, undefined, (error) => onError?.(String(error)))
      : null;
    void vmd;

    onReady?.({
      format: "mmd",
      morphs: morphs.map((morph) => morph.name),
      hasMouth: Boolean(mouth),
    });
  }, undefined, (error) => {
    if (!disposed) onError?.(error instanceof Error ? error.message : "The PMX/PMD model could not be loaded.");
  });

  function loop() {
    if (disposed) return;
    frame = requestAnimationFrame(loop);
    const delta = Math.min(0.05, clock.getDelta());
    if (mixer) mixer.update(delta);
    if (!mixer && mesh) {
      mesh.position.y += Math.sin(clock.elapsedTime * 1.8) * 0.0004;
    }
    renderer.render(scene, camera);
  }
  loop();

  return {
    setSpeaking,
    setMouth,
    setYaw(offset) { if (mesh) mesh.rotation.y = baseYaw + Number(offset || 0); },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      mixer?.stopAllAction();
      scene.traverse((object) => {
        if (object.isMesh) {
          object.geometry?.dispose?.();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) {
            if (!material) continue;
            for (const value of Object.values(material)) {
              if (value && value.isTexture) value.dispose();
            }
            material.dispose?.();
          }
        }
      });
      renderer.dispose();
    },
  };
}


/* ------------------------------------------------------------------ VRM */

/**
 * VRM stage for the Teto model. VRM carries a humanoid rig, MToon materials,
 * and named expressions (aa/ih/ou/ee/oh/blink/happy), so it gives us a real
 * character with mouth movement without a VMD dance.
 */
export function createVrmStage(canvas, { modelUrl, onError, onReady, headOnly = false } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 50);
  camera.position.set(0, 1.15, 3.4);
  camera.lookAt(0, 0.95, 0);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 2.2));
  const key = new THREE.DirectionalLight(0xfff4e6, 2.4);
  key.position.set(2, 3.5, 3);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffd6e8, 1.2);
  rim.position.set(-2, 2.2, -2);
  scene.add(rim);

  const group = new THREE.Group();
  scene.add(group);

  const clock = new THREE.Clock();
  let vrm = null;
  let disposed = false;
  let frame = 0;
  let speaking = false;
  let level = 0;
  let baseYaw = 0;
  let blinkTime = 2.4;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  function setMouth(value) {
    level = Math.max(0, Math.min(1, Number(value) || 0));
    if (!vrm?.expressionManager) return;
    try { vrm.expressionManager.setValue("aa", Math.min(1, level * 0.9)); } catch { /* no aa */ }
  }
  function setSpeaking(next) {
    speaking = Boolean(next);
    if (!speaking) setMouth(0);
  }

  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  loader.load(modelUrl, (gltf) => {
    if (disposed) return;
    vrm = gltf.userData.vrm;
    if (!vrm) {
      onError?.("The file is a glTF, but it has no VRM extension.");
      return;
    }
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    VRMUtils.rotateVRM0(vrm);
    vrm.scene.traverse((object) => { object.frustumCulled = false; });
    group.add(vrm.scene);

    const box = new THREE.Box3().setFromObject(vrm.scene);
    const size = box.getSize(new THREE.Vector3());
    const height = Math.max(size.y, 0.001);
    const scale = 1.65 / height;
    vrm.scene.scale.setScalar(scale);
    box.setFromObject(vrm.scene);
    const center = box.getCenter(new THREE.Vector3());
    vrm.scene.position.x -= center.x;
    vrm.scene.position.z -= center.z;
    vrm.scene.position.y -= box.min.y;

    // Fit the actual rendered height to the stage, independent of the VRM's
    // native unit scale.
    const fov = THREE.MathUtils.degToRad(camera.fov);
    const distance = (1.65 / 2) / Math.tan(fov / 2) * 1.12;
    camera.position.set(0, 0.95, distance);
    camera.lookAt(0, 0.9, 0);
    baseYaw = 0;
    group.rotation.y = baseYaw;

    if (headOnly) {
      vrm.update(0);
      vrm.scene.updateMatrixWorld(true);
      const headBone = vrm.humanoid?.getNormalizedBoneNode("head");
      if (headBone) {
        const headPos = new THREE.Vector3();
        headBone.getWorldPosition(headPos);
        camera.fov = 32;
        camera.near = 0.01;
        camera.position.set(headPos.x, headPos.y + 0.015, headPos.z + 0.62);
        camera.lookAt(headPos.x, headPos.y + 0.005, headPos.z);
        camera.updateProjectionMatrix();
      }
    }

    // Relax the T-pose into a standing idle.
    const lUpper = vrm.humanoid?.getNormalizedBoneNode("leftUpperArm");
    const rUpper = vrm.humanoid?.getNormalizedBoneNode("rightUpperArm");
    const lLower = vrm.humanoid?.getNormalizedBoneNode("leftLowerArm");
    const rLower = vrm.humanoid?.getNormalizedBoneNode("rightLowerArm");
    if (lUpper) { lUpper.rotation.z = 1.12; lUpper.rotation.x = 0.08; }
    if (rUpper) { rUpper.rotation.z = -1.12; rUpper.rotation.x = 0.08; }
    if (lLower) { lLower.rotation.z = 0.12; }
    if (rLower) { rLower.rotation.z = -0.12; }

    const expressions = vrm.expressionManager ? vrm.expressionManager.expressions.map((e) => e.expressionName) : [];
    setMouth(level);
    onReady?.({ format: "vrm", expressions, hasMouth: expressions.includes("aa") || expressions.includes("a") });
  }, undefined, (error) => {
    if (!disposed) onError?.(error instanceof Error ? error.message : "The VRM could not be loaded.");
  });

  function loop() {
    if (disposed) return;
    frame = requestAnimationFrame(loop);
    const delta = Math.min(0.05, clock.getDelta());
    const t = clock.elapsedTime;
    if (vrm) {
      const head = vrm.humanoid?.getNormalizedBoneNode("head");
      const chest = vrm.humanoid?.getNormalizedBoneNode("chest");
      if (head) {
        head.rotation.y = Math.sin(t * 0.55) * 0.045 + (speaking ? Math.sin(t * 2.1) * 0.015 : 0);
        head.rotation.x = Math.sin(t * 0.7) * 0.02 + (speaking ? Math.sin(t * 2.4) * 0.01 : 0);
      }
      if (chest) chest.rotation.x = Math.sin(t * 1.1) * 0.012;
      group.position.y = Math.sin(t * 1.4) * 0.004;
      blinkTime -= delta;
      if (blinkTime <= 0 && vrm.expressionManager) {
        blinkTime = 2.2 + Math.random() * 2.8;
        try {
          vrm.expressionManager.setValue("blink", 1);
          setTimeout(() => { try { vrm.expressionManager.setValue("blink", 0); } catch { /* ignore */ } }, 90);
        } catch { /* no blink */ }
      }
      vrm.update(delta);
    }
    renderer.render(scene, camera);
  }
  loop();

  return {
    setSpeaking,
    setMouth,
    setYaw(offset) { group.rotation.y = baseYaw + Number(offset || 0); },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      scene.traverse((object) => {
        if (object.isMesh) {
          object.geometry?.dispose?.();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) {
            if (!material) continue;
            for (const value of Object.values(material)) {
              if (value && value.isTexture) value.dispose();
            }
            material.dispose?.();
          }
        }
      });
      renderer.dispose();
    },
  };
}


export function createVrmHeadStage(canvas, options = {}) {
  return createVrmStage(canvas, { ...options, headOnly: true });
}
