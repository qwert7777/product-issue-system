const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const cron = require('node-cron');
const XLSX = require('xlsx');
const path = require('path');
const initDB = require('./db');

const app = express();
const PORT = 3000;
let db;

app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, '../public')));

// ========== API 接口 ==========

// 登录
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  
  // 1. 先尝试管理员登录
  if (username === 'admin') {
    const admin = await db.get('SELECT * FROM users WHERE username = ? AND password = ?', username, password);
    if (admin) {
      res.json({ 
        success: true, 
        user: { id: admin.id, username: admin.username, role: admin.role } 
      });
    } else {
      res.json({ success: false, message: '管理员密码错误' });
    }
    return;
  }

  // 2. 普通用户：任意用户名密码都能登录，不存在自动创建
  let user = await db.get('SELECT * FROM users WHERE username = ?', username);
  
  if (!user) {
    // 自动创建新用户
    const result = await db.run(
      'INSERT INTO users (username, password, role) VALUES (?, ?, ?)',
      username, password, 'user'
    );
    user = {
      id: result.lastID,
      username,
      role: 'user'
    };
  }

  res.json({ 
    success: true, 
    user: { id: user.id, username: user.username, role: user.role } 
  });
});

// 获取问题列表
app.get('/api/issues', async (req, res) => {
  const { shop, category, startDate, endDate } = req.query;
  
  let sql = 'SELECT * FROM issues';
  let params = [];
  let conditions = [];

  if (shop && shop !== '') {
    conditions.push('shop = ?');
    params.push(shop);
  }
  if (category && category !== '') {
    conditions.push('category = ?');
    params.push(category);
  }
  if (startDate) {
    conditions.push('date >= ?');
    params.push(startDate);
  }
  if (endDate) {
    conditions.push('date <= ?');
    params.push(endDate);
  }

  if (conditions.length > 0) {
    sql += ' WHERE ' + conditions.join(' AND ');
  }
  sql += ' ORDER BY date DESC, time DESC';

  const issues = await db.all(sql, ...params);
  issues.forEach(issue => {
    issue.images = issue.images ? JSON.parse(issue.images) : [];
  });

  res.json({ success: true, data: issues });
});

// 新增问题
app.post('/api/issues', async (req, res) => {
  const { shop, product, orderNo, category, description, author, images } = req.body;
  const now = new Date();
  const date = now.toISOString().split('T')[0];
  const time = now.toTimeString().slice(0, 5);

  const result = await db.run(`
    INSERT INTO issues (date, time, shop, product, orderNo, category, description, author, images)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, date, time, shop, product, orderNo || '-', category, description, author, JSON.stringify(images || []));

  res.json({ success: true, id: result.lastID });
});

// 点赞
app.post('/api/issues/:id/like', async (req, res) => {
  await db.run('UPDATE issues SET likes = likes + 1 WHERE id = ?', req.params.id);
  res.json({ success: true });
});

// 修改问题
app.put('/api/issues/:id', async (req, res) => {
  const { shop, product, orderNo, category, description } = req.body;
  await db.run(`
    UPDATE issues SET shop = ?, product = ?, orderNo = ?, category = ?, description = ?
    WHERE id = ?
  `, shop, product, orderNo, category, description, req.params.id);
  res.json({ success: true });
});

// 删除问题
app.delete('/api/issues/:id', async (req, res) => {
  await db.run('DELETE FROM issues WHERE id = ?', req.params.id);
  res.json({ success: true });
});

// 导出Excel
app.get('/api/export', async (req, res) => {
  const issues = await db.all('SELECT * FROM issues ORDER BY date DESC, time DESC');
  
  const data = issues.map(i => ({
    '日期': i.date,
    '时间': i.time,
    '店铺': i.shop,
    '产品': i.product,
    '订单号': i.orderNo,
    '问题分类': i.category,
    '问题描述': i.description,
    '登记人': i.author,
    '赞同数': i.likes
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(data);
  XLSX.utils.book_append_sheet(wb, ws, '问题列表');
  
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="产品问题汇总_${new Date().toISOString().split('T')[0]}.xlsx"`);
  res.send(buffer);
});

// 获取统计数据
app.get('/api/stats', async (req, res) => {
  const today = new Date().toISOString().split('T')[0];
  
  const totalRow = await db.get('SELECT COUNT(*) as count FROM issues');
  const hotRow = await db.get('SELECT COUNT(*) as count FROM issues WHERE likes >= 3');
  const todayRow = await db.get('SELECT COUNT(*) as count FROM issues WHERE date = ?', today);

  const categoryStats = await db.all(`
    SELECT category, COUNT(*) as count 
    FROM issues 
    GROUP BY category 
    ORDER BY count DESC
  `);

  const shopStats = await db.all(`
    SELECT shop, COUNT(*) as count 
    FROM issues 
    GROUP BY shop 
    ORDER BY count DESC 
    LIMIT 10
  `);

  const hotIssues = await db.all(`
    SELECT * FROM issues 
    WHERE likes >= 3 
    ORDER BY likes DESC 
    LIMIT 5
  `);

  res.json({
    success: true,
    data: { 
      total: totalRow.count, 
      hot: hotRow.count, 
      todayCount: todayRow.count, 
      categoryStats, 
      shopStats, 
      hotIssues 
    }
  });
});

// 获取周报列表
app.get('/api/reports', async (req, res) => {
  const reports = await db.all('SELECT * FROM weekly_reports ORDER BY week_start DESC');
  reports.forEach(r => r.stats = JSON.parse(r.stats));
  res.json({ success: true, data: reports });
});

// ========== 自动7天汇总 ==========
async function generateWeeklyReport() {
  console.log('📊 开始生成周报表...');
  
  const now = new Date();
  const weekEnd = new Date(now);
  weekEnd.setDate(now.getDate() - now.getDay());
  const weekStart = new Date(weekEnd);
  weekStart.setDate(weekEnd.getDate() - 6);

  const startStr = weekStart.toISOString().split('T')[0];
  const endStr = weekEnd.toISOString().split('T')[0];

  // 检查本周是否已生成
  const exists = await db.get('SELECT * FROM weekly_reports WHERE week_start = ?', startStr);
  if (exists) {
    console.log('✅ 本周报表已存在，跳过');
    return;
  }

  const issues = await db.all(`
    SELECT * FROM issues 
    WHERE date >= ? AND date <= ?
  `, startStr, endStr);

  const totalCount = issues.length;
  const hotCount = issues.filter(i => i.likes >= 3).length;

  // 分类统计
  const categoryStats = {};
  issues.forEach(i => {
    categoryStats[i.category] = (categoryStats[i.category] || 0) + 1;
  });

  // 店铺统计
  const shopStats = {};
  issues.forEach(i => {
    shopStats[i.shop] = (shopStats[i.shop] || 0) + 1;
  });

  // 热门问题
  const hotIssues = issues
    .filter(i => i.likes >= 3)
    .sort((a, b) => b.likes - a.likes)
    .slice(0, 5)
    .map(i => ({ product: i.product, description: i.description, likes: i.likes }));

  const stats = { categoryStats, shopStats, hotIssues };

  await db.run(`
    INSERT INTO weekly_reports (week_start, week_end, total_count, hot_count, stats)
    VALUES (?, ?, ?, ?, ?)
  `, startStr, endStr, totalCount, hotCount, JSON.stringify(stats));

  console.log(`✅ 周报表已生成：${startStr} ~ ${endStr}`);
}

// ========== 启动服务 ==========
async function startServer() {
  db = await initDB();
  
  // 立即生成一次测试报表
  await generateWeeklyReport();

  // 定时任务：每周一凌晨2点
  cron.schedule('0 2 * * 1', () => {
    generateWeeklyReport();
  });

  app.listen(PORT, () => {
    console.log('\n========================================');
    console.log('   🚀 产品问题登记系统已启动！');
    console.log('========================================');
    console.log(`📱 访问地址：http://localhost:${PORT}`);
    console.log(`👤 管理员账号：admin / admin123`);
    console.log(`📊 自动汇总：每周一凌晨2点生成周报`);
    console.log('\n在浏览器打开上面的地址即可使用！\n');
  });
}

startServer().catch(console.error);
