const vscode = require('vscode');

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.m4v'];

/**
 * A shared provider that renders the fireplace webview in both the sidebar and panel containers.
 */
class FireplaceViewProvider {
  /**
   * @param {vscode.Uri} extensionUri
   */
  constructor(extensionUri) {
    this.extensionUri = extensionUri;
    this.webviews = new Set();
    this.currentVideoFile = null;
  }

  /**
   * @param {vscode.WebviewView} webviewView
   */
  async resolveWebviewView(webviewView) {
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };

    const initialVideo = await this.ensureInitialVideo();
    webviewView.webview.html = getFireplaceHtml(webviewView.webview, this.extensionUri, initialVideo);

    this.webviews.add(webviewView);
    webviewView.onDidDispose(() => this.webviews.delete(webviewView));

    this.pushVideo(webviewView, initialVideo);
  }

  async ensureInitialVideo() {
    if (this.currentVideoFile) {
      return this.currentVideoFile;
    }
    const defaultVideo = await this.pickDefaultVideo();
    this.currentVideoFile = defaultVideo;
    return defaultVideo;
  }

  async pickDefaultVideo() {
    const videos = await this.getAvailableVideos();
    const exact = videos.find((name) => name.toLowerCase() === 'fireplace.mp4');
    if (exact) {
      return exact;
    }
    const startsWith = videos.find((name) => name.toLowerCase().startsWith('fireplace.'));
    return startsWith || videos[0] || null;
  }

  async getAvailableVideos() {
    try {
      const mediaDir = vscode.Uri.joinPath(this.extensionUri, 'media');
      const entries = await vscode.workspace.fs.readDirectory(mediaDir);
      return entries
        .filter(([name, type]) => type === vscode.FileType.File && VIDEO_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext)))
        .map(([name]) => name)
        .sort((a, b) => a.localeCompare(b));
    } catch (error) {
      console.error('Unable to read media directory:', error);
      return [];
    }
  }

  async setVideoForAll(fileName) {
    this.currentVideoFile = fileName || null;
    for (const view of this.webviews) {
      this.pushVideo(view, fileName);
    }
  }

  pushVideo(webviewView, fileName) {
    const webview = webviewView.webview;
    const src = fileName
      ? webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', fileName)).toString()
      : null;
    webview.postMessage({ type: 'setVideo', src, fileName });
  }
}

/**
 * @param {vscode.Webview} webview
 * @param {vscode.Uri} extensionUri
 * @param {string | null} initialVideoFile
 */
function getFireplaceHtml(webview, extensionUri, initialVideoFile) {
  const nonce = getNonce();
  const initialVideoUri = initialVideoFile
    ? webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', initialVideoFile))
    : '';

  return /* html */ `
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src ${webview.cspSource} https: data:; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}';">
        <title>Fireplace</title>
        <style nonce="${nonce}">
          * { box-sizing: border-box; }
          body {
            margin: 0;
            padding: 0;
            height: 100vh;
            background: radial-gradient(circle at 10% 10%, #1b0c0c 0, #0a0404 60%);
            color: #f4e7d6;
            font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
            display: grid;
            place-items: center;
            overflow: hidden;
          }
          .frame {
            position: relative;
            width: min(420px, 94vw);
            aspect-ratio: 4 / 3;
            border-radius: 14px;
            overflow: hidden;
            box-shadow:
              0 18px 40px rgba(0, 0, 0, 0.35),
              inset 0 0 0 1px rgba(255, 255, 255, 0.06);
            background: #0c0606;
          }
          .video-bg {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            object-fit: cover;
            filter: saturate(1.05) contrast(1.05) brightness(1.02);
          }
          .overlay {
            position: absolute;
            inset: 0;
            background: linear-gradient(180deg, rgba(0,0,0,0.05), rgba(0,0,0,0.25));
            pointer-events: none;
          }
          .status {
            position: absolute;
            bottom: 10px;
            right: 12px;
            padding: 6px 10px;
            background: rgba(0, 0, 0, 0.55);
            color: #fbe0c3;
            font-size: 12px;
            letter-spacing: 0.3px;
            border-radius: 10px;
            border: 1px solid rgba(255, 255, 255, 0.06);
            opacity: 0;
            transform: translateY(6px);
            transition: all 140ms ease-out;
            pointer-events: none;
          }
          .status.show {
            opacity: 1;
            transform: translateY(0);
          }
          .fallback {
            position: absolute;
            inset: 0;
            display: none;
            align-items: center;
            justify-content: center;
            padding: 12px;
            text-align: center;
            color: #fbe0c3;
            background: radial-gradient(circle at 20% 20%, rgba(255, 153, 102, 0.25), rgba(0,0,0,0.7));
          }
          .fallback strong { display: block; margin-bottom: 4px; }
          .frame:hover { cursor: pointer; }
        </style>
      </head>
      <body>
        <div class="frame">
          <video id="fireplaceVideo" class="video-bg" src="${initialVideoUri}" autoplay muted loop playsinline></video>
          <div class="overlay"></div>
          <div class="status" id="status"></div>
          <div class="fallback" id="fallback">
            <div id="fallback-message">
              <strong>No fireplace video found.</strong>
              Drop a file named <code>fireplace.mp4</code> (or webm) into the <code>media/</code> folder and reload.
            </div>
          </div>
        </div>
        <script nonce="${nonce}">
          (function() {
            const vscodeApi = acquireVsCodeApi();
            const video = document.getElementById('fireplaceVideo');
            const fallback = document.getElementById('fallback');
            const fallbackMessage = document.getElementById('fallback-message');
            const status = document.getElementById('status');
            if (!video) { return; }

            let statusTimer;

            const showFallback = (message) => {
              if (message && fallbackMessage) {
                fallbackMessage.innerHTML = message;
              }
              fallback.style.display = 'flex';
            };

            const hideFallback = () => {
              fallback.style.display = 'none';
            };

            const showStatus = (text) => {
              if (!status) { return; }
              status.textContent = text;
              status.classList.add('show');
              clearTimeout(statusTimer);
              statusTimer = setTimeout(() => status.classList.remove('show'), 900);
            };

            const setVideoSource = (src, fileName) => {
              if (!src) {
                showFallback(fileName
                  ? '<strong>Cannot load ' + fileName + '.</strong>'
                  : '<strong>No fireplace video found.</strong> Drop a file into the <code>media/</code> folder.');
                return;
              }
              hideFallback();
              video.src = src;
              video.load();
              video.play().then(() => showStatus('Playing')).catch(() => showStatus('Paused (tap to try again)'));
            };

            video.addEventListener('error', () => showFallback('Unable to load the selected video.'));

            // Try to play the initial source (if any).
            if (video.src) {
              video.play().catch(() => showStatus('Paused (autoplay blocked?)'));
            } else {
              showFallback();
            }

            // Toggle play/pause on click.
            video.addEventListener('click', () => {
              if (video.paused) {
                video.play().then(() => showStatus('Playing')).catch(() => showStatus('Paused (tap to try again)'));
              } else {
                video.pause();
                showStatus('Paused');
              }
            });

            window.addEventListener('message', (event) => {
              const message = event.data || {};
              if (message.type === 'setVideo') {
                setVideoSource(message.src, message.fileName);
              }
            });
          })();
        </script>
      </body>
    </html>
  `;
}

function getNonce() {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 16; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  const provider = new FireplaceViewProvider(context.extensionUri);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('fireplace.sidebar', provider),
    vscode.window.registerWebviewViewProvider('fireplace.panel', provider),
    vscode.commands.registerCommand('fireplace.showPanel', async () => {
      try {
        await vscode.commands.executeCommand('workbench.view.extension.fireplacePanel');
      } catch (error) {
        vscode.window.showInformationMessage('Open the Fireplace view from the panel tab to get cozy.');
      }
    }),
    vscode.commands.registerCommand('fireplace.chooseVideo', async () => {
      const videos = await provider.getAvailableVideos();
      if (!videos.length) {
        vscode.window.showWarningMessage('No video files found in the media folder. Add an MP4/WebM and try again.');
        return;
      }

      const pick = await vscode.window.showQuickPick(
        videos.map((label) => ({ label })),
        { placeHolder: 'Select a fireplace video from the media folder' }
      );

      if (!pick) {
        return;
      }

      await provider.setVideoForAll(pick.label);
      vscode.window.showInformationMessage(`Fireplace video set to ${pick.label}`);
    })
  );
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
};
