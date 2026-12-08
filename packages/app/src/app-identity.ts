import { app } from 'electron';
import { mkdirSync } from 'fs';
import path from 'path';

// 在配置、日志及浏览器模块读取路径之前隔离社区版数据。
app.setName('OCS Desktop Community');
const userData = path.join(app.getPath('appData'), app.getName());
mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
