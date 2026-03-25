const DB_NAME = 'CutImageDB';
const STORE_NAME = 'handles';

function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = (e) => { e.target.result.createObjectStore(STORE_NAME); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function saveHandle(handle) {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(handle, 'directoryHandle');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  });
}

function loadHandle() {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get('directoryHandle');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  const imageInput = document.getElementById('imageInput');
  const uploadArea = document.getElementById('uploadArea');
  const preview = document.getElementById('preview');
  const previewContainer = document.getElementById('previewContainer');
  const cutBtn = document.getElementById('cutBtn');
  const status = document.getElementById('status');
  const selectFolderBtn = document.getElementById('selectFolderBtn');
  const folderName = document.getElementById('folderName');
  const openFolderBtn = document.getElementById('openFolderBtn');

  openFolderBtn.addEventListener('click', () => {
    chrome.downloads.showDefaultFolder();
  });

  let loadedImage = null;
  let directoryHandle = null;

  try {
    const handle = await loadHandle();
    if (handle) {
      if (await handle.queryPermission({ mode: 'readwrite' }) === 'granted') {
        directoryHandle = handle;
        folderName.textContent = 'Thư mục lưu: ' + directoryHandle.name;
      } else {
        directoryHandle = handle; 
        folderName.textContent = 'Thư mục lưu (Cần nhấp "Cắt" để xác nhận): ' + handle.name;
      }
    }
  } catch (err) {
    console.log('Error loading handle', err);
  }

  selectFolderBtn.addEventListener('click', async () => {
    try {
      directoryHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await saveHandle(directoryHandle);
      folderName.textContent = 'Thư mục lưu: ' + directoryHandle.name;
    } catch (err) {
      console.log('User cancelled or error:', err);
    }
  });

  // Xử lý sự kiện kéo thả
  uploadArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadArea.style.backgroundColor = '#eef2f5';
    uploadArea.style.borderColor = '#3498db';
  });

  uploadArea.addEventListener('dragleave', () => {
    uploadArea.style.backgroundColor = '#fff';
    uploadArea.style.borderColor = '#bdc3c7';
  });

  uploadArea.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadArea.style.backgroundColor = '#fff';
    uploadArea.style.borderColor = '#bdc3c7';
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFile(e.dataTransfer.files[0]);
    }
  });

  // Xử lý sự kiện chọn file từ thẻ input
  imageInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFile(e.target.files[0]);
    }
  });

  // Xử lý sự kiện dán ảnh từ clipboard (Ctrl+V hoặc Cmd+V)
  document.addEventListener('paste', (e) => {
    if (e.clipboardData && e.clipboardData.files && e.clipboardData.files.length > 0) {
      const file = e.clipboardData.files[0];
      if (file.type.startsWith('image/')) {
        e.preventDefault();
        handleFile(file);
      }
    } else if (e.clipboardData.items) {
      for (const item of e.clipboardData.items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleFile(file);
            break;
          }
        }
      }
    }
  });

  function handleFile(file) {
    if (!file.type.startsWith('image/')) {
      alert('Vui lòng chọn một tệp hình ảnh.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      preview.src = e.target.result;
      previewContainer.style.display = 'block';
      
      const img = new Image();
      img.onload = () => {
        loadedImage = img;
        cutBtn.disabled = false;
        status.textContent = '';
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  // Hàm tải ảnh dạng chuỗi (serial promises) để tránh Chrome tải quá nhiều file cùng lúc
  async function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    return new Promise((resolve) => {
      chrome.downloads.download({
        url: url,
        filename: filename,
        saveAs: false
      }, (downloadId) => {
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        resolve(downloadId);
      });
    });
  }

  cutBtn.addEventListener('click', async () => {
    if (!loadedImage) return;

    // Yêu cầu quyền ngay khi click để không bị hết hiệu lực của 'user gesture'
    if (directoryHandle && await directoryHandle.queryPermission({ mode: 'readwrite' }) !== 'granted') {
      try {
        const permission = await directoryHandle.requestPermission({ mode: 'readwrite' });
        if (permission !== 'granted') throw new Error("Permission denied");
        // Bấm được là thành công, ta gỡ cảnh báo trên UI đi
        folderName.textContent = 'Thư mục lưu: ' + directoryHandle.name;
      } catch (e) {
        console.warn("Lỗi xác nhận quyền, sẽ tải bằng Defaults Downloads", e);
        directoryHandle = null; // Rơi rụng thư mục, đưa về download truyền thống
      }
    }

    cutBtn.disabled = true;
    status.textContent = 'Đang tiến hành cắt...';

    // Đánh mã thời gian theo mili-giây để file lưu đợt này không đè lên đợt trước
    const sessionTime = Date.now();

    const width = loadedImage.width;
    const height = loadedImage.height;
    
    // Tính kích thước mỗi ô (1/3 chiều rộng và 1/3 chiều cao)
    const sliceWidth = width / 3;
    const sliceHeight = height / 3;

    const slices = [];
    let count = 0;

    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        count++;
        // Ghi nhớ index cho vòng lặp hiện tại để không bị đè bởi closure
        const currentIndex = count; 
        
        // Tạo canvas mới ở mỗi vòng lặp để tránh việc ghi đè lên canvas đang xử lý toBlob
        const canvas = document.createElement('canvas');
        canvas.width = sliceWidth;
        canvas.height = sliceHeight;
        const ctx = canvas.getContext('2d');
        
        // Cắt và vẽ phần được chọn lên canvas
        ctx.drawImage(
          loadedImage,
          col * sliceWidth, row * sliceHeight, sliceWidth, sliceHeight, // Source 
          0, 0, sliceWidth, sliceHeight // Destination
        );

        // Chuyển canvas thành blob
        const blobPromise = new Promise(resolve => {
          canvas.toBlob((blob) => {
            resolve({ blob, index: currentIndex });
          }, 'image/png');
        });
        slices.push(blobPromise);
      }
    }

    try {
      const results = await Promise.all(slices);
      
      status.textContent = 'Đang lưu ảnh...';
      
      // Tải lần lượt từng ảnh về máy
      for (const result of results) {
        const fileName = `cut_image_${sessionTime}_${result.index}.png`;
        if (directoryHandle) {
          try {
            const fileHandle = await directoryHandle.getFileHandle(fileName, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(result.blob);
            await writable.close();
          } catch (err) {
            console.error('Lỗi khi lưu file:', err);
            await downloadBlob(result.blob, fileName);
          }
        } else {
          await downloadBlob(result.blob, fileName);
        }
      }
      
      status.textContent = 'Hoàn thành tải 9 ảnh!';

      if (directoryHandle) {
        openFolderBtn.style.display = 'none';
        status.innerHTML += '<br><small style="color: #7f8c8d;">Hãy mở File Explorer để xem trong mục: ' + directoryHandle.name + '</small>';
      } else {
        openFolderBtn.style.display = 'block';
      }
      
    } catch (e) {
      console.error(e);
      status.textContent = 'Có lỗi xảy ra.';
    } finally {
      cutBtn.disabled = false;
    }
  });
});
