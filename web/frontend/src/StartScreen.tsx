interface StartScreenProps {
  onBegin: () => void;
}

export function StartScreen({ onBegin }: StartScreenProps) {
  return (
    <div className="start-screen">
      <h1>Robot Description Setup Assistant</h1>
      <p>Browse the robot catalog and preview robots in 3D.</p>
      <button type="button" onClick={onBegin}>
        Browse robots
      </button>
    </div>
  );
}
