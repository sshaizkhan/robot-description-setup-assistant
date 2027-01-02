import * as THREE from "three";

/** Set on meshes whose colors are linear already, which only the COLLADA loader does. */
export const LINEAR_COLORS = "linearColors";

// Many CAD files paint a robot in a pure screen color. Paint looks different.
const PAINT: [screen: string, paint: string][] = [
  ["#ffff00", "#f5bd12"], // FANUC
  ["#0000ff", "#0b57a4"], // Yaskawa
  ["#0052ff", "#0b57a4"],
  ["#2126bf", "#0b57a4"],
  ["#f54021", "#f26a1b"], // KUKA
  ["#ff0000", "#d0202e"],
  ["#8cef31", "#7ab648"], // FANUC collaborative robots
];
// How much hue (0 to 1), saturation and lightness may differ from the screen color.
const NEAR = { h: 0.02, s: 0.25, l: 0.15 };

/** The color to show for a color of a robot file. */
export function paintColor(color: THREE.Color): THREE.Color {
  const own = color.getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
  for (const [screen, paint] of PAINT) {
    const pure = new THREE.Color(screen).getHSL(
      { h: 0, s: 0, l: 0 },
      THREE.SRGBColorSpace,
    );
    const hue = Math.abs(own.h - pure.h);
    if (
      Math.min(hue, 1 - hue) < NEAR.h &&
      Math.abs(own.s - pure.s) < NEAR.s &&
      Math.abs(own.l - pure.l) < NEAR.l
    ) {
      return new THREE.Color(paint);
    }
  }
  return color.clone();
}

function toStandard(
  source: THREE.Material,
  linearColors: boolean,
): THREE.MeshStandardMaterial {
  const { color, map } = source as THREE.MeshPhongMaterial;
  const base = color?.clone() ?? new THREE.Color(0xffffff);
  // Colors in robot files are sRGB, but the mesh bundle and the URDF loader pass them on
  // as linear. Without this step every color is too pale: KUKA orange turns yellow.
  if (!linearColors) base.convertSRGBToLinear();
  return new THREE.MeshStandardMaterial({
    color: map ? base : paintColor(base),
    map: map ?? null,
    roughness: 0.5,
    metalness: 0,
    side: source.side,
    transparent: source.transparent,
    opacity: source.opacity,
  });
}

/** Give every mesh the same kind of material, whatever file format it comes from. */
export function prepareMaterials(root: THREE.Object3D): void {
  const done = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const convert = (source: THREE.Material) => {
      if (source.userData.prepared) return source; // a mesh that came late runs this again
      let result = done.get(source);
      if (!result) {
        result = toStandard(source, mesh.userData[LINEAR_COLORS] === true);
        result.userData.prepared = true;
        done.set(source, result);
        source.dispose();
      }
      return result;
    };
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map(convert)
      : convert(mesh.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  });
}

/** Free GPU resources (geometries, materials, textures) under an object. */
export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    // Geometry decoded from a project's file is shared by every scene built from it (#333).
    if (!mesh.geometry?.userData?.shared) mesh.geometry?.dispose?.();
    if (!mesh.material) return;
    for (const material of [mesh.material].flat()) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}
