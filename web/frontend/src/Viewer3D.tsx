import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import URDFLoader, { type URDFRobot } from "urdf-loader";
import { resolvePackageUrl } from "./meshUrl";

interface Viewer3DProps {
  urdfXml: string;
  meshBase: string;
  liveJoints?: Record<string, number> | null;
}

export function Viewer3D({ urdfXml, meshBase, liveJoints }: Viewer3DProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const robotRef = useRef<URDFRobot | null>(null);
  const [joints, setJoints] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, number>>({});
  const [showCollision, setShowCollision] = useState(false);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !urdfXml) return;

    const width = mount.clientWidth || 600;
    const height = mount.clientHeight || 400;

    // Viewer stays dark regardless of the app theme.
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0e1117);
    scene.fog = new THREE.Fog(0x0e1117, 7, 16);

    scene.add(new THREE.HemisphereLight(0xbcd6ff, 0x1a130a, 0.95));
    const key = new THREE.DirectionalLight(0xffffff, 1.35);
    key.position.set(2.5, 3.5, 2);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffd9b0, 0.45);
    fill.position.set(-2.5, 1.5, -1.5);
    scene.add(fill);

    const grid = new THREE.GridHelper(6, 24, 0x34404f, 0x1b212b);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.7;
    scene.add(grid);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 100);
    camera.position.set(1.6, 1.15, 1.6);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0.25, 0);
    controls.update();

    const loader = new URDFLoader();
    loader.packages = (pkg: string) =>
      resolvePackageUrl(meshBase, `package://${pkg}`);
    loader.parseCollision = true;

    const robot = loader.parse(urdfXml);
    // URDF is Z-up; rotate so Z points up in three.js (Y-up) view.
    robot.rotation.x = -Math.PI / 2;
    scene.add(robot);
    robotRef.current = robot;
    const movable = Object.entries(robot.joints)
      .filter(([, j]) => j.jointType !== "fixed")
      .map(([name]) => name);
    setJoints(movable);
    setValues(Object.fromEntries(movable.map((n) => [n, 0])));

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(raf);
      controls.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      robotRef.current = null;
    };
  }, [urdfXml, meshBase]);

  useEffect(() => {
    const robot = robotRef.current;
    if (!robot) return;
    robot.traverse((child) => {
      const c = child as THREE.Object3D & {
        isURDFCollider?: boolean;
        isURDFVisual?: boolean;
      };
      if (c.isURDFCollider) c.visible = showCollision;
      if (c.isURDFVisual) c.visible = !showCollision;
    });
  }, [showCollision, joints]);

  useEffect(() => {
    const robot = robotRef.current;
    if (!robot || !liveJoints) return;
    for (const [name, value] of Object.entries(liveJoints)) {
      robot.setJointValue(name, value);
    }
  }, [liveJoints]);

  const setJoint = (name: string, value: number) => {
    setValues((v) => ({ ...v, [name]: value }));
    robotRef.current?.setJointValue(name, value);
  };

  const randomizePose = () => {
    const next: Record<string, number> = {};
    for (const name of joints) {
      const value = (Math.random() * 2 - 1) * Math.PI;
      next[name] = value;
      robotRef.current?.setJointValue(name, value);
    }
    setValues(next);
  };

  return (
    <div className="viewer3d">
      <div ref={mountRef} className="viewer-canvas" />
      <div className="viewer-controls">
        <div className="viewer-actions">
          <label className="viewer-toggle">
            <input
              type="checkbox"
              checked={showCollision}
              onChange={(e) => setShowCollision(e.target.checked)}
            />
            <span>Show collision</span>
          </label>
          {!liveJoints && joints.length > 0 && (
            <button
              type="button"
              className="randomize-btn"
              onClick={randomizePose}
            >
              ⟲ Randomize pose
            </button>
          )}
        </div>
        {liveJoints ? (
          <p className="live-note">Live ROS joint states</p>
        ) : (
          <div className="joint-grid">
            {joints.map((name) => (
              <label className="joint-row" key={name}>
                <span className="joint-name">{name}</span>
                <input
                  type="range"
                  min={-Math.PI}
                  max={Math.PI}
                  step={0.01}
                  value={values[name] ?? 0}
                  onChange={(e) => setJoint(name, Number(e.target.value))}
                />
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
