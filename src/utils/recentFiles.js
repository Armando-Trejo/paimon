export const RECENT_FILES_KEY = 'paimon_recent_files';
export const MAX_RECENT_FILES = 10;

export const getRecentFiles = () => {
  try {
    const data = localStorage.getItem(RECENT_FILES_KEY);
    return data ? JSON.parse(data) : [];
  } catch (e) {
    console.error('Failed to get recent files', e);
    return [];
  }
};

export const addRecentFile = (file) => {
  try {
    const files = getRecentFiles();
    // Add new file at the beginning
    const newFiles = [
      {
        ...file,
        id: Date.now().toString(),
        timestamp: new Date().toISOString()
      },
      ...files
    ].slice(0, MAX_RECENT_FILES); // Keep only the latest ones
    
    localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(newFiles));
    return newFiles;
  } catch (e) {
    console.error('Failed to add recent file', e);
    return getRecentFiles();
  }
};

export const deleteRecentFile = (id) => {
  try {
    const files = getRecentFiles();
    const newFiles = files.filter(f => f.id !== id);
    localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(newFiles));
    return newFiles;
  } catch (e) {
    console.error('Failed to delete recent file', e);
    return getRecentFiles();
  }
};

export const clearRecentFiles = () => {
  localStorage.removeItem(RECENT_FILES_KEY);
};
