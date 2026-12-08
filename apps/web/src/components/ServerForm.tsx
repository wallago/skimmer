import { type FormEvent, useState } from "react";

interface Props {
  server: string;
  /** The Tauri app: no site to fall back on, so the URL is required. */
  native: boolean;
  onSave: (server: string) => void;
  /** Absent when there is nothing to go back to: no server set yet. */
  onClose?: () => void;
}

/** Where `skimmer serve` is. */
export function ServerForm({ server, native, onSave, onClose }: Props) {
  const [url, setUrl] = useState(server);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave(url.trim());
  };
  return (
    <div className="backdrop">
      <form className="dialog" role="dialog" aria-label="Server" onSubmit={submit}>
        <h2>Server</h2>
        <label>
          URL of <code>skimmer serve</code>
          <input
            type="url"
            placeholder={native ? "https://skimmer.example.com" : "this site"}
            required={native}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <div className="buttons">
          <span className="grow" />
          {onClose && (
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          )}
          <button type="submit" className="primary">
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
