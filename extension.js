const vscode = require('vscode');

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.m4v'];
const EDITOR_VIEW_TYPE = 'fireplace.editor';
const SCENE_NAMES = new Map([
  ['fireplace', 'Hearth at Dusk'],
  ['fireplace2', 'Cabin Embers'],
  ['fireplace3', 'Pinewood Campfire'],
  ['fireplace4', 'Winter Hearth'],
  ['fireplace5', 'Oak Log Fire'],
  ['fireplace6', 'Fireside Glow'],
  ['fireplace7', 'Midnight Campfire'],
  ['fireplace8', 'Woodland Firepit'],
  ['fireplace9', 'Quiet Coals'],
  ['fireplace10', 'Lakeside Campfire'],
  ['fireplace11', 'Stone Cottage Hearth'],
  ['fireplace12', 'Golden Kindling'],
  ['fireplace13', 'Evening Bonfire'],
  ['fireplace14', 'Last Light Embers'],
]);
const SOUND_TRACKS = [
  { label: 'No sound', fileName: '' },
  { label: 'Fireplace Sound 1', fileName: 'FireplaceSound1.mp3' },
  { label: 'Fireplace Sound 2', fileName: 'FireplaceSound2.mp3' },
];
const DEFAULT_SOUND_VOLUME = 50;

/**
 * Renders the fireplace and shares its media controls across views.
 */
class FireplaceViewProvider {
  /**
   * @param {vscode.ExtensionContext} context
   */
  constructor({ extensionUri, globalState }) {
    this.extensionUri = extensionUri;
    this.preferences = globalState;
    this.webviews = new Set();
    this.currentVideoFile = null;
    const savedSound = globalState.get('soundFile');
    this.soundTrack = SOUND_TRACKS.find(({ fileName }) => fileName === savedSound) ?? SOUND_TRACKS[0];
    this.soundVolume = globalState.get('soundVolume', DEFAULT_SOUND_VOLUME);
    this.soundOwner = null;
    this.soundStopping = false;
  }

  /**
   * @param {vscode.WebviewView} webviewView
   */
  resolveWebviewView(webviewView) {
    return this.attachWebview(webviewView);
  }

  /**
   * @param {vscode.WebviewView | vscode.WebviewPanel} view
   */
  async attachWebview(view) {
    const { webview } = view;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };

    this.webviews.add(view);
    const onVisibilityChange = () => {
      this.pushVideo(view);
      if (view.visible) {
        this.pushSound(view);
      } else {
        this.releaseSound(view);
      }
    };
    const visibility = view.onDidChangeVisibility
      ? view.onDidChangeVisibility(onVisibilityChange)
      : view.onDidChangeViewState(onVisibilityChange);
    view.onDidDispose(() => {
      this.webviews.delete(view);
      visibility.dispose();
      this.releaseSound(view);
    });

    await this.ensureInitialVideo();
    if (!this.webviews.has(view)) {
      return;
    }

    webview.onDidReceiveMessage((message) => {
      // VS Code can recreate the webview document when it moves between windows.
      if (message?.type === 'ready') {
        this.pushVideo(view);
        if (this.soundOwner === view) {
          this.releaseSound(view);
        } else {
          this.pushSound(view);
        }
        return;
      }
      if (message?.type === 'chooseVideo') {
        return vscode.commands.executeCommand('fireplace.chooseVideo');
      }
      return this.handleSoundMessage(view, message);
    });
    webview.html = getFireplaceHtml(webview);
  }

  async ensureInitialVideo() {
    if (!this.currentVideoFile) {
      const videos = await this.getAvailableVideos();
      const savedVideo = this.preferences.get('videoFile');
      this.currentVideoFile ??= videos.includes(savedVideo) ? savedVideo : this.pickDefaultVideo(videos);
    }
  }

  pickDefaultVideo(videos) {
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
    this.currentVideoFile = fileName;
    for (const view of this.webviews) {
      this.pushVideo(view, true);
    }
    await this.preferences.update('videoFile', fileName);
  }

  pushVideo({ webview, visible }, selected = false) {
    const fileName = this.currentVideoFile;
    const src = fileName
      ? webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', fileName)).toString()
      : null;
    webview.postMessage({ type: 'videoState', src, visible, selected });
  }

  async chooseSound() {
    const track = await vscode.window.showQuickPick(SOUND_TRACKS, {
      placeHolder: 'Choose a fireplace sound',
    });
    if (!track) {
      return;
    }
    this.soundTrack = track;
    if (!track.fileName && this.soundOwner) {
      this.soundStopping = true;
    }
    this.syncSound();
    await this.preferences.update('soundFile', track.fileName);
  }

  handleSoundMessage(view, message) {
    switch (message?.type) {
      case 'chooseSound':
        return this.chooseSound();
      case 'toggleSound':
        if (this.soundStopping || !view.visible || !this.soundTrack.fileName) {
          this.pushSound(view);
        } else {
          if (this.soundOwner) {
            this.soundStopping = true;
          } else {
            this.soundOwner = view;
          }
          this.syncSound();
        }
        break;
      case 'soundStopped':
        if (this.soundStopping) {
          this.releaseSound(view);
        }
        break;
      case 'soundFailed':
        this.releaseSound(view);
        break;
      case 'soundVolume':
        if (Number.isInteger(message.value) && message.value >= 0 && message.value <= 100) {
          this.soundVolume = message.value;
          this.syncSound(view);
          if (message.commit) {
            return this.preferences.update('soundVolume', this.soundVolume);
          }
        }
        break;
    }
  }

  releaseSound(view) {
    if (this.soundOwner === view) {
      this.soundOwner = null;
      this.soundStopping = false;
      this.syncSound();
    }
  }

  syncSound(except) {
    for (const view of this.webviews) {
      if (view !== except && view.visible) {
        this.pushSound(view);
      }
    }
  }

  pushSound(view) {
    const isOwner = this.soundOwner === view;
    const playing = Boolean(this.soundOwner) && !this.soundStopping;
    const { fileName, label } = this.soundTrack;
    const src = fileName
      ? view.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', fileName)).toString()
      : null;
    view.webview.postMessage({
      type: 'soundState',
      src,
      label,
      volume: this.soundVolume,
      playing,
      playHere: isOwner && playing,
      stopping: this.soundStopping,
      stopHere: isOwner && this.soundStopping,
    });
  }
}

/**
 * @param {vscode.Webview} webview
 */
function getFireplaceHtml(webview) {
  const nonce = getNonce();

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
            padding: 3vh 3vw;
            height: 100vh;
            background: radial-gradient(circle at 10% 10%, #1b0c0c 0, #0a0404 60%);
            color: #f4e7d6;
            font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
            display: grid;
            grid-template: minmax(0, 1fr) / minmax(0, 1fr);
            overflow: hidden;
          }
          .stage {
            position: relative;
            container-type: size;
            display: grid;
            place-items: center;
          }
          .frame {
            position: relative;
            width: min(100cqw, calc(100cqh * 4 / 3));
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
          .status,
          .playback-controls,
          .sound-error:not(:empty) {
            background: rgba(0, 0, 0, 0.55);
            color: #fbe0c3;
            border: 1px solid rgba(255, 255, 255, 0.06);
            border-radius: 10px;
          }
          .status {
            position: absolute;
            top: 10px;
            right: 12px;
            padding: 6px 10px;
            font-size: 12px;
            letter-spacing: 0.3px;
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
          .video-bg:hover { cursor: pointer; }
          .playback-controls {
            --control-size: clamp(18px, 16cqw, 24px);
            position: absolute;
            inset-block-end: max(4px, calc((100cqh - 75cqw) / 2 + 4px));
            inset-inline: 0;
            margin-inline: auto;
            z-index: 1;
            width: max-content;
            max-width: 100%;
            display: flex;
            align-items: center;
            gap: 1px;
            padding: 2px 4px;
          }
          @media (hover: hover) {
            .playback-controls {
              opacity: 0;
              transform: translateY(3px);
              pointer-events: none;
              transition: opacity 160ms ease, transform 160ms ease;
            }
            body:hover .playback-controls,
            .playback-controls:has(:focus-visible) {
              opacity: 1;
              transform: translateY(0);
              pointer-events: auto;
            }
          }
          @media (prefers-reduced-motion: reduce) {
            .playback-controls { transition: none; }
          }
          .playback-controls button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex: 0 0 var(--control-size);
            height: var(--control-size);
            gap: 2px;
            border: 0;
            border-radius: 5px;
            padding: 0;
            background: transparent;
            color: inherit;
            font: 14px/1 system-ui, sans-serif;
          }
          .playback-controls button:hover:enabled {
            background: rgb(255 229 211 / 17%);
            cursor: pointer;
          }
          .playback-controls button:disabled { opacity: 0.45; }
          .playback-controls :focus-visible {
            outline: 1px solid var(--vscode-focusBorder, #f4e7d6);
            outline-offset: 1px;
          }
          .video-picker {
            display: grid;
            place-items: center;
            width: 13px;
            height: 10px;
            border: 1px solid currentColor;
            border-radius: 2px;
          }
          .video-picker::before,
          .playback-toggle::before {
            content: "";
            width: 7px;
            height: 9px;
            background: currentColor;
            clip-path: polygon(0 0, 100% 50%, 0 100%);
          }
          .video-picker::before {
            width: 4px;
            height: 5px;
          }
          .playback-toggle[data-playing]::before {
            background: linear-gradient(90deg, currentColor 32%, transparent 32% 68%, currentColor 68%);
            clip-path: none;
          }
          .playback-toggle span {
            font-size: 8px;
            opacity: 0.8;
          }
          .volume-slider {
            flex: 0 1 42px;
            min-width: 0;
            width: 42px;
            height: var(--control-size);
            margin: 0 1px 0 3px;
            accent-color: #fbe0c3;
            cursor: pointer;
          }
          .sound-error {
            position: absolute;
            bottom: calc(100% + 3px);
            right: 0;
            width: max-content;
            max-width: 100%;
            font-size: 11px;
            pointer-events: none;
          }
          .sound-error:not(:empty) { padding: 4px 6px; }
        </style>
      </head>
      <body>
        <main class="stage">
          <div class="frame">
            <video id="fireplaceVideo" class="video-bg" preload="metadata" muted loop playsinline></video>
            <div class="overlay"></div>
            <div class="status" id="status"></div>
            <div class="fallback" id="fallback">
              <div id="fallback-message">
                <strong>No fireplace video found.</strong>
                Drop a file named <code>fireplace.mp4</code> (or webm) into the <code>media/</code> folder and reload.
              </div>
            </div>
          </div>
          <audio id="fireplaceSound" loop preload="none"></audio>
          <div class="playback-controls" role="group" aria-label="Fireplace controls">
            <button type="button" id="chooseVideo" aria-label="Choose Video" title="Choose Video">
              <span class="video-picker" aria-hidden="true"></span>
            </button>
            <button type="button" id="chooseSound" aria-label="Choose Audio" title="Choose Audio">
              <span aria-hidden="true">♫</span>
            </button>
            <button type="button" class="playback-toggle" id="toggleVideo" aria-label="Play Video" title="Play Video" disabled>
              <span aria-hidden="true">V</span>
            </button>
            <button type="button" class="playback-toggle" id="toggleSound" aria-label="Play Audio" title="Play Audio" disabled>
              <span aria-hidden="true">A</span>
            </button>
            <input id="soundVolume" class="volume-slider" type="range" min="0" max="100" value="${DEFAULT_SOUND_VOLUME}" aria-label="Audio volume" title="Audio volume">
            <span class="sound-error" id="soundError" role="status"></span>
          </div>
        </main>
        <script nonce="${nonce}">
          (function() {
            const vscodeApi = acquireVsCodeApi();
            const video = document.getElementById('fireplaceVideo');
            const fallback = document.getElementById('fallback');
            const fallbackMessage = document.getElementById('fallback-message');
            const status = document.getElementById('status');
            const audio = document.getElementById('fireplaceSound');
            const chooseVideo = document.getElementById('chooseVideo');
            const chooseSound = document.getElementById('chooseSound');
            const toggleVideo = document.getElementById('toggleVideo');
            const toggleSound = document.getElementById('toggleSound');
            const volume = document.getElementById('soundVolume');
            const soundError = document.getElementById('soundError');

            let statusTimer;
            let videoSource = null;
            let videoVisible = false;
            let pausedSource = vscodeApi.getState()?.pausedSource;
            let selectedSound = null;
            let soundSource = null;
            let soundAttempt = 0;

            const showFallback = (message) => {
              if (message && fallbackMessage) {
                fallbackMessage.textContent = message;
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

            const setPlaybackButton = (button, playing, media) => {
              button.toggleAttribute('data-playing', playing);
              button.title = (playing ? 'Pause ' : 'Play ') + media;
              button.setAttribute('aria-label', button.title);
            };

            const updateVideoButton = () => {
              toggleVideo.disabled = !videoSource || Boolean(video.error);
              setPlaybackButton(toggleVideo, !video.paused && !video.error, 'Video');
            };

            const syncVideoPlayback = () => {
              if (!videoSource || pausedSource === videoSource || !videoVisible || document.hidden) {
                video.pause();
                return;
              }
              if (video.paused && !video.error) {
                video.play().catch((error) => {
                  if (error.name !== 'AbortError') {
                    showStatus('Paused (tap to try again)');
                  }
                });
              }
            };

            const setVideoState = ({ src, visible, selected }) => {
              videoVisible = visible;
              if (pausedSource && (selected || pausedSource !== src)) {
                pausedSource = undefined;
                vscodeApi.setState({ pausedSource });
              }

              if (src !== videoSource) {
                videoSource = src;
                if (src) {
                  video.src = src;
                  hideFallback();
                } else {
                  video.removeAttribute('src');
                  video.load();
                }
              } else if (selected && video.error) {
                video.load();
                hideFallback();
              }
              if (!src) {
                showFallback();
              }
              syncVideoPlayback();
              updateVideoButton();
            };

            const stopSound = () => {
              soundSource = null;
              soundAttempt++;
              audio.pause();
            };

            const reportSoundError = () => {
              if (soundSource && !soundError.textContent) {
                soundAttempt++;
                audio.pause();
                soundError.textContent = 'Could not play audio. Try again.';
                vscodeApi.postMessage({ type: 'soundFailed' });
              }
            };

            const playSound = (src, muted) => {
              audio.muted = muted;
              if (src === soundSource) {
                return;
              }
              soundSource = src;
              const attempt = ++soundAttempt;
              soundError.textContent = '';
              if (audio.src !== soundSource) {
                audio.src = soundSource;
              } else if (audio.error) {
                audio.load();
              }
              audio.play().catch(() => {
                if (attempt === soundAttempt) {
                  reportSoundError();
                }
              });
            };

            const setSoundState = (message) => {
              selectedSound = message.src;
              chooseSound.title = selectedSound ? 'Choose Audio (' + message.label + ')' : 'Choose Audio';
              chooseSound.setAttribute('aria-label', chooseSound.title);
              toggleSound.disabled = !selectedSound || message.stopping;
              setPlaybackButton(toggleSound, message.playing, 'Audio');
              volume.value = message.volume;
              audio.volume = message.volume / 100;

              if (message.playHere) {
                playSound(selectedSound, false);
              } else if (soundSource) {
                stopSound();
              }
              if (message.stopHere) {
                vscodeApi.postMessage({ type: 'soundStopped' });
              }
            };

            chooseVideo.addEventListener('click', () => {
              vscodeApi.postMessage({ type: 'chooseVideo' });
            });
            chooseSound.addEventListener('click', () => {
              soundError.textContent = '';
              vscodeApi.postMessage({ type: 'chooseSound' });
            });
            toggleSound.addEventListener('click', () => {
              const start = !toggleSound.disabled && !toggleSound.hasAttribute('data-playing');
              vscodeApi.postMessage({ type: 'toggleSound' });
              if (start) {
                // Start in the user gesture. The provider makes this view audible once it owns playback.
                playSound(selectedSound, true);
              }
            });
            const updateVolume = (commit) => {
              audio.volume = volume.valueAsNumber / 100;
              vscodeApi.postMessage({ type: 'soundVolume', value: volume.valueAsNumber, commit });
            };
            volume.addEventListener('input', () => updateVolume(false));
            volume.addEventListener('change', () => updateVolume(true));
            audio.addEventListener('error', reportSoundError);
            window.addEventListener('pagehide', stopSound);

            video.addEventListener('error', () => {
              showFallback('Unable to load the selected video.');
              updateVideoButton();
            });
            video.addEventListener('play', updateVideoButton);
            video.addEventListener('pause', updateVideoButton);
            video.addEventListener('playing', () => showStatus('Playing'));
            document.addEventListener('visibilitychange', syncVideoPlayback);
            window.addEventListener('pagehide', () => video.pause());

            const toggleVideoPlayback = () => {
              if (!videoSource) {
                return;
              }
              pausedSource = video.paused ? undefined : videoSource;
              vscodeApi.setState({ pausedSource });
              if (pausedSource) {
                showStatus('Paused');
              }
              syncVideoPlayback();
              updateVideoButton();
            };
            video.addEventListener('click', toggleVideoPlayback);
            toggleVideo.addEventListener('click', toggleVideoPlayback);

            window.addEventListener('message', (event) => {
              const message = event.data || {};
              if (message.type === 'videoState') {
                setVideoState(message);
              } else if (message.type === 'soundState') {
                setSoundState(message);
              }
            });
            vscodeApi.postMessage({ type: 'ready' });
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
  const provider = new FireplaceViewProvider(context);
  let editorPanel;

  /** @param {vscode.WebviewPanel} panel */
  function attachEditor(panel) {
    editorPanel = panel;
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'fireplace-icon.png');
    panel.onDidDispose(() => {
      if (editorPanel === panel) {
        editorPanel = undefined;
      }
    });
    return provider.attachWebview(panel);
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('fireplace.sidebar', provider),
    vscode.window.registerWebviewViewProvider('fireplace.panel', provider),
    vscode.window.registerWebviewPanelSerializer(EDITOR_VIEW_TYPE, {
      deserializeWebviewPanel: attachEditor,
    }),
    vscode.commands.registerCommand('fireplace.openEditor', () => {
      if (editorPanel) {
        editorPanel.reveal();
        return;
      }

      return attachEditor(vscode.window.createWebviewPanel(EDITOR_VIEW_TYPE, 'Fireplace', vscode.ViewColumn.Active));
    }),
    vscode.commands.registerCommand('fireplace.showPanel', async () => {
      try {
        await vscode.commands.executeCommand('workbench.view.extension.fireplacePanel');
      } catch (error) {
        vscode.window.showInformationMessage('Open the Fireplace view from the panel tab to get cozy.');
      }
    }),
    vscode.commands.registerCommand('fireplace.chooseSound', () => provider.chooseSound()),
    vscode.commands.registerCommand('fireplace.chooseVideo', async () => {
      const videos = await provider.getAvailableVideos();
      if (!videos.length) {
        vscode.window.showWarningMessage('No video files found in the media folder. Add an MP4/WebM and try again.');
        return;
      }

      const pick = await vscode.window.showQuickPick(
        videos.map((fileName) => {
          const stem = fileName.slice(0, fileName.lastIndexOf('.'));
          const label = SCENE_NAMES.get(stem.toLowerCase()) ?? (stem.replace(/[_-]+/g, ' ').trim() || fileName);
          return { label, description: fileName, fileName };
        }),
        { placeHolder: 'Choose a fireplace scene', matchOnDescription: true }
      );

      if (!pick) {
        return;
      }

      await provider.setVideoForAll(pick.fileName);
      vscode.window.showInformationMessage(`Fireplace scene set to ${pick.label}`);
    })
  );
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
};
