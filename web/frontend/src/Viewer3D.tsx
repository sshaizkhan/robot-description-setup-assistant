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
  const [showCollision, setShowCollision] = useState(false);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !urdfXml) return;

    const width = mount.clientWidth || 600;
    const height = mount.clientHeight || 400;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1e1e1e);
    scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const dir = new THREE.DirectionalLight(0xffffff, 1.0);
    dir.position.set(1, 1, 1);
    scene.add(dir);

    const camera = new THREE.PerspectiveCamera(50, width / height, 0.01, 100);
    camera.position.set(1, 1, 1);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);

    const loader = new URDFLoader();
    loader.packages = (pkg: string) =>
      resolvePackageUrl(meshBase, `package://${pkg}`);
    loader.parseCollision = true;

    const robot = loader.parse(urdfXml);
    // URDF is Z-up; rotate so Z points up in three.js (Y-up) view.
    robot.rotation.x = -Math.PI / 2;
    scene.add(robot);
    robotRef.current = robot;
    setJoints(
      Object.entries(robot.joints)
        .filter(([, j]) => j.jointType !== "fixed")
        .map(([name]) => name),
    );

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
    robotRef.current?.setJointValue(name, value);
  };

  return (
    <div>
      <div
        ref={mountRef}
        style={{ width: "100%", height: 400, border: "1px solid #444" }}
      />
      <label>
        <input
          type="checkbox"
          checked={showCollision}
          onChange={(e) => setShowCollision(e.target.checked)}
        />
        Show collision
      </label>
      {liveJoints ? (
        <p className="live-note">Live ROS joint states</p>
      ) : (
        <div>
          {joints.map((name) => (
            <div key={name}>
              <label>
                {name}
                <input
                  type="range"
                  min={-Math.PI}
                  max={Math.PI}
                  step={0.01}
                  defaultValue={0}
                  onChange={(e) => setJoint(name, Number(e.target.value))}
                />
              </label>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
