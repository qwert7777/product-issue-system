#!/bin/bash
cd "$(dirname "$0")"

echo "===================================="
echo "   📋 产品问题登记系统"
echo "===================================="
echo ""

# 检查Node.js
if ! command -v node &> /dev/null; then
    echo "❌ 未检测到 Node.js，请先安装："
    echo "   访问 https://nodejs.org/ 下载安装 LTS 版本"
    echo ""
    read -p "按回车键退出"
    exit 1
fi

echo "✅ Node.js 已安装"

# 检查依赖
if [ ! -d "node_modules" ]; then
    echo ""
    echo "📦 第一次启动，正在安装依赖..."
    npm install
fi

echo ""
echo "🚀 正在启动服务..."
echo ""

# 启动服务
node server/index.js
