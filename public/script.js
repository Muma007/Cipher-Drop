// Check JS enabled
document.querySelector('header').style.display = 'none';

// Vars
let peerConnection;
let dataChannel;
let file;
let fileMeta = null;
let isSender = false;
let hasSentOffer = false;
let peerPresent = false;
let roomId = new URLSearchParams(window.location.search).get('id') || null;
const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsHost = location.host || 'localhost:3000';
const signalingServer = `${wsProtocol}//${wsHost}/`;
let ws;

// Init WebSocket for signaling
function initSignaling() {
  ws = new WebSocket(signalingServer + (roomId || crypto.randomUUID()));
  ws.onopen = () => {
    if (!roomId) { // Sender: Generate room/link
      roomId = ws.url.split('/').pop();
      const link = `${window.location.origin}/?id=${roomId}`;
      showShareUI(link);
    }
  };
  ws.onmessage = handleSignalingMessage;
}

// Handle drag/drop or click
const dropArea = document.getElementById('drop-area');
const shareRow = document.getElementById('share-row');
const shareInput = document.getElementById('share-link');
const copyBtn = document.getElementById('copy-btn');
const waBtn = document.getElementById('wa-btn');
const mailBtn = document.getElementById('mail-btn');
const nativeShareBtn = document.getElementById('native-share');
const progressWrap = document.getElementById('progress');
const progressBar = document.getElementById('progress-bar');
const progressText = document.getElementById('progress-text');
const progressLabel = document.getElementById('progress-label');
dropArea.addEventListener('dragover', (e) => e.preventDefault());
dropArea.addEventListener('drop', (e) => {
  e.preventDefault();
  handleFile(e.dataTransfer.files[0]);
});
dropArea.addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.onchange = (e) => handleFile(e.target.files[0]);
  input.click();
});

function handleFile(selectedFile) {
  file = selectedFile;
  fileMeta = { name: file.name, size: file.size, type: file.type };
  isSender = true;
  initSignaling(); // Start as sender
  setupPeerConnection(true); // isInitiator=true for sender
  // If a peer is already present (joined earlier), start offer now
  if (peerPresent && !hasSentOffer) {
    createAndSendOffer();
  }
}

function setupPeerConnection(isInitiator) {
  peerConnection = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] // Free STUN
  });

  if (isInitiator) {
    dataChannel = peerConnection.createDataChannel('fileTransfer');
    dataChannel.onopen = () => sendFile();
    if ('bufferedAmountLowThreshold' in dataChannel) {
      dataChannel.bufferedAmountLowThreshold = 1024 * 1024;
    }
  } else {
    peerConnection.ondatachannel = (e) => {
      dataChannel = e.channel;
      dataChannel.onmessage = receiveFile;
    };
  }

  peerConnection.onicecandidate = (e) => {
    if (e.candidate) ws.send(JSON.stringify({ type: 'candidate', candidate: e.candidate }));
  };
}

function handleSignalingMessage(e) {
  const data = JSON.parse(e.data);
  if (data.type === 'offer') {
    setupPeerConnection(false); // Receiver
    peerConnection.setRemoteDescription(data.offer)
      .then(() => peerConnection.createAnswer())
      .then(answer => peerConnection.setLocalDescription(answer))
      .then(() => ws.send(JSON.stringify({ type: 'answer', answer: peerConnection.localDescription })));
  } else if (data.type === 'answer') {
    peerConnection.setRemoteDescription(data.answer);
  } else if (data.type === 'candidate') {
    peerConnection.addIceCandidate(data.candidate);
  } else if (data.type === 'peer-joined') {
    peerPresent = true;
    if (isSender && peerConnection && !hasSentOffer) {
      createAndSendOffer();
    }
  } else if (data.type === 'peer-present') {
    peerPresent = true;
    if (isSender && peerConnection && !hasSentOffer) {
      createAndSendOffer();
    }
  } else if (data.type === 'peer-left') {
    peerPresent = false;
    hasSentOffer = false;
  }
}

function createAndSendOffer() {
  if (!peerConnection) return;
  peerConnection.createOffer()
    .then(offer => peerConnection.setLocalDescription(offer))
    .then(() => {
      hasSentOffer = true;
      ws.send(JSON.stringify({ type: 'offer', offer: peerConnection.localDescription }));
    });
}

// Sender: Stream file in chunks (no size limit)
function sendFile() {
  const chunkSize = 16384;
  const reader = new FileReader();
  let offset = 0;
  // send metadata first
  dataChannel.send(JSON.stringify({ __meta: true, name: file.name, size: file.size, type: file.type }));
  if (progressWrap) {
    progressWrap.style.display = 'block';
    progressLabel.textContent = 'Sending…';
    progressBar.value = 0;
    progressText.textContent = `0% (0 / ${formatBytes(file.size)})`;
  }

  reader.onload = (e) => {
    dataChannel.send(e.target.result);
    offset += e.target.result.byteLength;
    if (progressWrap) {
      const percent = Math.floor((offset / file.size) * 100);
      progressBar.value = percent;
      progressText.textContent = `${percent}% (${formatBytes(offset)} / ${formatBytes(file.size)})`;
    }
    if (offset < file.size) {
      if (dataChannel.bufferedAmount && dataChannel.bufferedAmountLowThreshold && dataChannel.bufferedAmount > dataChannel.bufferedAmountLowThreshold) {
        dataChannel.onbufferedamountlow = () => {
          dataChannel.onbufferedamountlow = null;
          readSlice(offset);
        };
      } else {
        readSlice(offset);
      }
    } else {
      dataChannel.send('done');
    }
  };

  function readSlice(o) {
    const slice = file.slice(o, o + chunkSize);
    reader.readAsArrayBuffer(slice);
  }
  readSlice(0);
}

// Receiver: Auto-download
let receivedBuffers = [];
let receiveMeta = null;
let fileWriter = null;
let receivedBytesCount = 0;
async function receiveFile(e) {
  if (typeof e.data === 'string') {
    if (e.data === 'done') {
      if (fileWriter) {
        try { await fileWriter.close(); } catch(_){}
      } else {
        const blob = new Blob(receivedBuffers, { type: receiveMeta?.type || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = receiveMeta?.name || 'download';
        a.click();
      }
      receivedBuffers = [];
      receiveMeta = null;
      fileWriter = null;
      receivedBytesCount = 0;
      if (progressWrap) progressWrap.style.display = 'none';
    } else {
      try {
        const maybeMeta = JSON.parse(e.data);
        if (maybeMeta && maybeMeta.__meta) {
          receiveMeta = maybeMeta;
          if (progressWrap) {
            progressWrap.style.display = 'block';
            progressLabel.textContent = 'Receiving…';
            progressBar.value = 0;
            progressText.textContent = `0% (0 / ${formatBytes(receiveMeta.size)})`;
          }
          if (window.showSaveFilePicker) {
            try {
              const suggestedExt = (receiveMeta.name && receiveMeta.name.includes('.')) ? receiveMeta.name.split('.').pop() : '';
              const handle = await window.showSaveFilePicker({
                suggestedName: receiveMeta.name || 'download',
                types: receiveMeta.type ? [{ description: receiveMeta.type, accept: { [receiveMeta.type]: suggestedExt ? [`.${suggestedExt}`] : ['.bin'] } }] : undefined
              });
              fileWriter = await handle.createWritable();
            } catch(_) { fileWriter = null; }
          }
        }
      } catch (_) {
        // ignore
      }
    }
    return;
  }
  const chunk = await ensureArrayBuffer(e.data);
  if (fileWriter) {
    try { await fileWriter.write(new Uint8Array(chunk)); } catch(_){}
    receivedBytesCount += chunk.byteLength;
  } else {
    receivedBuffers.push(chunk);
    receivedBytesCount = receivedBuffers.reduce((acc, cur) => acc + cur.byteLength, 0);
  }
  if (receiveMeta && progressWrap) {
    const percent = Math.floor((receivedBytesCount / receiveMeta.size) * 100);
    progressBar.value = percent;
    progressText.textContent = `${percent}% (${formatBytes(receivedBytesCount)} / ${formatBytes(receiveMeta.size)})`;
  }
}

// If roomId in URL, init as receiver
if (roomId) {
  initSignaling();
  // Wait for offer (handled in onmessage)
}

// Add progress bars, etc., for UX
function showShareUI(link) {
  if (!shareRow) return;
  shareInput.value = link;
  shareRow.style.display = 'inline-flex';
  if (navigator.share) nativeShareBtn.style.display = 'inline-block';
  copyBtn.onclick = async () => {
    try { await navigator.clipboard.writeText(link); copyBtn.textContent = 'Copied'; setTimeout(()=>copyBtn.textContent='Copy',1500);} catch(e){}
  };
  waBtn.onclick = () => {
    const url = `https://wa.me/?text=${encodeURIComponent('Download via Cipher Drop: ' + link)}`;
    window.open(url, '_blank');
  };
  mailBtn.onclick = () => {
    const url = `mailto:?subject=${encodeURIComponent('File via Cipher Drop')}&body=${encodeURIComponent(link)}`;
    window.location.href = url;
  };
  nativeShareBtn.onclick = async () => {
    try { await navigator.share({ title: 'Cipher Drop', text: 'Download via Cipher Drop', url: link }); } catch(e){}
  };
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  if (!bytes) return '';
  const sizes = ['B','KB','MB','GB','TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${sizes[i]}`;
}

async function ensureArrayBuffer(data) {
  if (data instanceof ArrayBuffer) return data;
  if (data instanceof Blob) return await data.arrayBuffer();
  if (data?.buffer instanceof ArrayBuffer) return data.buffer;
  return new TextEncoder().encode(String(data)).buffer;
}