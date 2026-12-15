// ==UserScript==
// @name         BISTU教务系统一键评教
// @namespace    https://github.com/CN-MRZZJ/tampermonkey-scripts
// @version      4.0.1
// @description  在BISTU（北京信息科技大学）教务系统评教页面右侧添加一键评教按钮，自动选中所有评教选项。适配旧版 wspjyyapp 与新版 pjapp（我的评教）问卷
// @author       MRZZJ
// @match        https://jwxt.bistu.edu.cn/jwapp/sys/wspjyyapp/*
// @match        https://jwxt.bistu.edu.cn/jwapp/sys/pjapp/*
// @grant        none
// @run-at       document-end
// @unwrap
// @license      MIT
// @homepageURL  https://github.com/CN-MRZZJ/tampermonkey-scripts
// @supportURL   https://github.com/CN-MRZZJ/tampermonkey-scripts/issues
// @updateURL    https://raw.githubusercontent.com/CN-MRZZJ/tampermonkey-scripts/main/bistu-jwxt-auto-evaluate.user.js
// @downloadURL  https://raw.githubusercontent.com/CN-MRZZJ/tampermonkey-scripts/main/bistu-jwxt-auto-evaluate.user.js
// @icon         https://info.bistu.edu.cn//home/icon.jpg
// ==/UserScript==

(function() {
    'use strict';

    /**
     * 等待页面完全加载
     * @param {Function} callback - 页面加载完成后执行的回调函数
     */
    function waitForPageLoad(callback) {
        if (document.readyState === 'complete') {
            callback();
        } else {
            window.addEventListener('load', callback);
        }
    }

    /**
     * 规范化选项文字：去掉“A.”“B.”前缀与空白
     * @param {string} text
     * @returns {string}
     */
    function normalizeLabel(text) {
        return (text || '')
            .replace(/[\s\u00a0]+/g, '')
            .replace(/^[A-Za-z][.、．:：]/, '');
    }

    /**
     * 按语义给选项打分，用于在新版问卷中优先选择“认同/满意”一类的最优选项
     * @param {string} label
     * @returns {number}
     */
    function scoreOption(label) {
        if (/^(优秀|非常满意|很满意|完全认同|非常认同|很认同)$/.test(label)) return 100;
        if (/^(满意|认同|同意|良好|较好)$/.test(label)) return 80;
        if (/^(基本满意|基本认同|一般)$/.test(label)) return 60;
        if (/^(不满意|不认同|不同意|否)$/.test(label)) return -1;
        return 0;
    }

    /**
     * 从一组新版问卷单选按钮中挑出最优选项
     * @param {Element[]} radios
     * @returns {Element|null}
     */
    function pickBestRadio(radios) {
        let best = null;
        let bestScore = -Infinity;
        radios.forEach(radio => {
            const textEl = radio.querySelector('.jqx-radiobutton-text');
            const label = normalizeLabel(textEl ? textEl.textContent : '');
            const score = scoreOption(label);
            if (score > bestScore) {
                bestScore = score;
                best = radio;
            }
        });
        return best || radios[0] || null;
    }

    /**
     * 判断新版问卷的 jqx 单选按钮是否已选中
     * @param {Element} radio
     * @returns {boolean}
     */
    function isRadioChecked(radio) {
        if (radio.getAttribute('aria-checked') === 'true') {
            return true;
        }
        const hidden = radio.querySelector('input[type="hidden"]');
        return !!(hidden && hidden.value === 'true');
    }

    /**
     * 点击新版 pjapp 问卷中的 jqx 单选按钮
     * @param {Element} radio
     */
    function clickRadio(radio) {
        radio.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
        radio.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
        radio.click();
        if (isRadioChecked(radio)) {
            return;
        }
        // 极端情况下 jqx 未响应 DOM click，直接调用控件 API 选中
        const $ = window.jQuery;
        if ($ && $.fn && typeof $.fn.jqxRadioButton === 'function') {
            try {
                $(radio).jqxRadioButton('check');
            } catch (error) {
                console.warn('jqxRadioButton check 调用失败：', error);
            }
        }
    }

    /**
     * 获取新版问卷的 Vue 根实例。
     * 新版问卷每次选中选项都会触发一次同步 AJAX（保存+算分），
     * 批量选中 170 组会串行发起 170 次同步请求导致页面假死；
     * 因此需要在批量操作期间临时屏蔽该回调，结束后统一计算一次。
     * @returns {object|null}
     */
    function findWjtxVm() {
        const anchor = document.querySelector('.wjtxQuestionContainer')
            || document.querySelector('#wjtxRoot')
            || document.querySelector('#wjtx-root');
        let el = anchor;
        while (el) {
            if (el.__vue__ && Array.isArray(el.__vue__.teachers)) {
                return el.__vue__;
            }
            el = el.parentElement;
        }
        return null;
    }

    /**
     * 新版 pjapp（我的评教 / 填写问卷）处理逻辑
     * @returns {{selected: number, skipped: number, total: number, radios: number}|null}
     */
    function evaluateNewForm() {
        const root = document.querySelector('#wjtxRoot, #wjtx-root, .wjtx-root');
        if (!root) {
            return null;
        }

        const wrappers = root.querySelectorAll('.wjtxQuestionOptionContainer .wjtxQuestionAnswerWrapper');
        let selected = 0;
        let skipped = 0;
        let total = 0;
        let radioCount = 0;

        // 批量操作前屏蔽站点的同步保存/算分回调，避免连续同步 XHR 卡死页面
        const vm = findWjtxVm();
        if (!vm) {
            // 找不到 Vue 实例时不能安全地屏蔽同步回调，放弃批量点击以免页面假死
            return { aborted: true, selected: 0, skipped: 0, total: 0, radios: 0 };
        }
        let originalCalc = null;
        if (vm && typeof vm.onCalculateScore === 'function') {
            originalCalc = vm.onCalculateScore;
            vm.onCalculateScore = function() {
                return vm.teacherScore;
            };
        }

        try {
            wrappers.forEach(wrapper => {
                const radios = Array.from(wrapper.querySelectorAll('.wjtxRadioButton[role="radio"]'));
                if (radios.length === 0) {
                    // 主观题（textarea）等非选择题，跳过
                    return;
                }
                total++;

                // 已有作答的题组不覆盖，保留用户已选结果
                if (radios.some(isRadioChecked)) {
                    skipped++;
                    return;
                }

                const target = pickBestRadio(radios);
                if (target) {
                    clickRadio(target);
                    selected++;
                    radioCount += radios.length;
                }
            });
        } finally {
            if (originalCalc) {
                vm.onCalculateScore = originalCalc;
            }
        }

        // 恢复回调后统一保存、算分一次（与手动完成最后一题的行为一致）
        if (originalCalc && selected > 0) {
            try {
                vm.calculateScore();
            } catch (error) {
                console.warn('恢复后统一保存/算分失败：', error);
            }
        }

        if (total === 0) {
            return null;
        }
        return { selected, skipped, total, radios: radioCount };
    }

    /**
     * 旧版 wspjyyapp 处理逻辑
     * @returns {{selected: number, skipped: number, total: number, radios: number}|null}
     */
    function evaluateLegacyForm() {
        const radioGroups = document.querySelectorAll('.bh-radio.bh-radio-group-h');
        if (radioGroups.length === 0) {
            return null;
        }

        let selected = 0;
        let skipped = 0;
        radioGroups.forEach(group => {
            const input = group.querySelector('input[type="radio"]') || (group.childNodes[1] && group.childNodes[1].querySelector('input'));
            if (!input) {
                return;
            }
            if (input.checked) {
                skipped++;
                return;
            }
            input.checked = true;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            selected++;
        });
        return { selected, skipped, total: radioGroups.length, radios: radioGroups.length };
    }

    /**
     * 创建一键评教按钮并绑定点击事件
     */
    function createButton() {
        // 避免重复创建按钮
        if (document.getElementById('onekey-pj-btn')) {
            return;
        }

        // 创建按钮元素
        const btn = document.createElement('button');
        btn.id = 'onekey-pj-btn';
        btn.textContent = '一键评教';

        // 按钮样式（强制优先级，避免被页面样式覆盖）
        btn.style.cssText = `
            position: fixed !important;
            right: 20px !important;
            top: 100px !important;
            z-index: 99999 !important;
            padding: 15px 25px !important;
            background-color: #ff4d4f !important;
            color: white !important;
            border: none !important;
            border-radius: 8px !important;
            font-size: 18px !important;
            cursor: pointer !important;
            box-shadow: 0 4px 12px rgba(0,0,0,0.3) !important;
            transition: all 0.3s !important;
            opacity: 1 !important;
            display: block !important;
        `;

        // 鼠标悬停/离开样式切换
        btn.addEventListener('mouseover', () => {
            btn.style.backgroundColor = '#ff7875 !important';
        });
        btn.addEventListener('mouseout', () => {
            btn.style.backgroundColor = '#ff4d4f !important';
        });

        // 一键评教核心逻辑
        btn.addEventListener('click', () => {
            try {
                // 优先处理新版 pjapp 问卷，再回退旧版 wspjyyapp
                const result = evaluateNewForm() || evaluateLegacyForm();

                if (result && result.aborted) {
                    alert('⚠️ 未能识别新版问卷实例，已取消批量操作以避免页面卡死\n请刷新页面后重试，或将浏览器控制台报错反馈到 Issue');
                    return;
                }

                if (!result || result.total === 0) {
                    alert('⚠️ 未找到评教选项！\n可能原因：\n1. 还未进入具体评教条目\n2. 请先点击“立刻评教”打开填写问卷窗口\n3. 页面DOM结构已变更');
                    return;
                }

                if (result.selected === 0) {
                    alert(`✅ 所有题目均已有作答（共 ${result.total} 组），未做修改\n请检查后手动点击页面上的“提交”按钮`);
                    return;
                }

                alert(`✅ 一键评教完成！\n成功选中 ${result.selected} 组题目（共 ${result.radios} 个选项）\n跳过已有作答 ${result.skipped} 组\n请检查后手动点击页面上的“提交”按钮`);
            } catch (error) {
                console.error('一键评教执行出错：', error);
                alert('❌ 评教执行出错！\n请刷新页面重试，或检查浏览器控制台报错信息');
            }
        });

        // 将按钮添加到页面
        document.body.appendChild(btn);
        console.log('✅ 一键评教按钮已成功创建');
    }

    // 页面加载完成后延迟创建按钮（兼容异步加载）
    waitForPageLoad(() => {
        setTimeout(createButton, 1000);
    });

    // 监听路由变化（适配单页应用，重新创建按钮）
    let lastHref = window.location.href;
    setInterval(() => {
        if (window.location.href !== lastHref) {
            lastHref = window.location.href;
            setTimeout(createButton, 500);
        }
    }, 500);

})();
