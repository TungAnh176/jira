#!/usr/bin/env node

require('dotenv').config();
const axios = require('axios');
const inquirer = require('inquirer');
const fs = require('fs');
const csv = require('csv-parser');
const ExcelJS = require('exceljs');
const path = require('path');
inquirer.registerPrompt('datetime', require('inquirer-datepicker-prompt'));

const BASE_URL = process.env.JIRA_BASE_URL;
const PROJECT_KEY = process.env.JIRA_PROJECT_KEY;
const API_ENDPOINT = process.env.JIRA_API_ENDPOINT || '/rest/api/2/issue';

// Helper to get local date in YYYY-MM-DD
function getLocalYMD(d) {
  if (!d) return undefined;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function createJiraIssue(payload, token) {
  try {
    const response = await axios.post(`${BASE_URL}${API_ENDPOINT}`, payload, {
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      }
    });
    return { success: true, key: response.data.key, url: `${BASE_URL}/browse/${response.data.key}` };
  } catch (error) {
    let errorMsg = error.message;
    if (error.response && error.response.data) {
      errorMsg = JSON.stringify(error.response.data);
    }
    return { success: false, error: errorMsg };
  }
}

function buildPayload(data) {
  const payload = {
    fields: {
      project: { key: PROJECT_KEY },
      issuetype: { name: data.issueType },
      summary: data.summary.trim()
    }
  };

  if (data.parentKey) {
    payload.fields.parent = { key: data.parentKey };
  }

  // Optional: Description
  if (data.description && data.description.trim() !== '') {
    payload.fields.description = data.description.trim();
  }
  
  // DueDate
  if (data.dueDate) {
    const dueDateStr = data.dueDate instanceof Date ? getLocalYMD(data.dueDate) : data.dueDate.trim();
    if (dueDateStr !== '') {
      payload.fields.customfield_10300 = `${dueDateStr}T00:00:00.000+0700`;
    }
  }
  
  // Optional: Priority
  if (data.priority && data.priority !== 'None' && data.priority.trim() !== '') {
    payload.fields.priority = { name: data.priority };
  }

  // Optional: Assignee
  if (data.assignee && data.assignee.trim() !== '') {
    payload.fields.assignee = { name: data.assignee.trim() };
  }

  // Optional: Labels
  if (data.labels && data.labels.trim() !== '') {
    payload.fields.labels = data.labels.split(',').map(l => l.trim()).filter(l => l !== '');
  }

  // Optional: Environment
  if (data.issueType === 'Bug' && data.environment && data.environment.trim() !== '') {
    payload.fields.environment = data.environment.trim();
  }

  return payload;
}

function getQuestions(isSubtask = false) {
  return [
    {
      type: 'list',
      name: 'issueType',
      message: 'Select Issue Type:',
      choices: ['Task', 'Bug', 'Story', 'Sub-task'],
      default: 'Task',
      when: () => !isSubtask // Skip asking type if it's a Sub-task
    },
    {
      type: 'input',
      name: 'parentKey',
      message: 'Nhập mã Task cha (Ví dụ: VAI-123):',
      when: (answers) => answers.issueType === 'Sub-task' && !isSubtask,
      validate: input => input.trim() !== '' ? true : 'Parent Key không được để trống khi tạo Sub-task lẻ!'
    },
    {
      type: 'input',
      name: 'summary',
      message: isSubtask ? '✅ Tên công việc con (Sub-task Summary):' : 'Summary (Required):',
      validate: input => input.trim() !== '' ? true : 'Summary cannot be empty!'
    },
    {
      type: 'input',
      name: 'description',
      message: 'Description (Optional):'
    },
    {
      type: 'datetime',
      name: 'dueDate',
      message: 'Select Due Date (Hạn chót):',
      format: ['yyyy', '/', 'mm', '/', 'dd'],
      initial: new Date()
    },
    {
      type: 'list',
      name: 'priority',
      message: 'Priority (Optional):',
      choices: ['Highest', 'High', 'Medium', 'Low', 'Lowest', 'None'],
      default: 'Medium'
    },
    {
      type: 'input',
      name: 'assignee',
      message: 'Assignee Username (Người thực hiện - Optional):'
    },
    {
      type: 'input',
      name: 'labels',
      message: 'Labels (Optional, cách nhau bằng phẩy VD: api,hotfix):'
    },
    {
      type: 'input',
      name: 'environment',
      message: 'Environment (Môi trường test Bug - Optional):',
      when: (answers) => answers.issueType === 'Bug' && !isSubtask
    }
  ];
}

async function manualFlow(token) {
  console.log('--- KHỞI TẠO ISSUE CHA ---');
  const answers = await inquirer.prompt(getQuestions(false));
  
  console.log(`\nCreating ${answers.issueType} in Jira (${PROJECT_KEY})...`);
  const payload = buildPayload(answers);
  const result = await createJiraIssue(payload, token);
  
  if (result.success) {
    console.log(`\n✅ Thành công! Đã tạo: ${result.url}\n`);
    
    // Sub-tasks loop
    let wantSubtasks = true;
    let subtaskCount = 1;
    
    while(wantSubtasks) {
      const { confirmSubtask } = await inquirer.prompt([
        {
          type: 'confirm',
          name: 'confirmSubtask',
          message: `Bạn có muốn tạo Sub-task #${subtaskCount} nối vào (Parent: ${result.key}) không?`,
          default: false
        }
      ]);

      if (!confirmSubtask) {
        wantSubtasks = false;
        break;
      }

      console.log(`\n--- NHẬP THÔNG TIN SUB-TASK #${subtaskCount} ---`);
      const subAnswers = await inquirer.prompt(getQuestions(true));
      subAnswers.issueType = 'Sub-task'; // Cố định
      subAnswers.parentKey = result.key;
      
      const subPayload = buildPayload(subAnswers);
      const subResult = await createJiraIssue(subPayload, token);

      if (subResult.success) {
        console.log(`✅ [OK] Đã tạo Sub-task: ${subResult.url}\n`);
        subtaskCount++;
      } else {
        console.error(`❌ [LỖI] Tạo Sub-task thất bại: ${subResult.error}\n`);
      }
    }
    
    console.log(`\nKết thúc luồng tạo bằng tay! 🎉\n`);
  } else {
    console.error('\n❌ Failed to create Jira issue.');
    console.error('Error Details:', result.error);
    process.exit(1);
  }
}

async function csvFlow(token) {
  const { fileSource } = await inquirer.prompt([
    {
      type: 'input',
      name: 'fileSource',
      message: 'Enter CSV file path OR Google Sheets Public Link (Share -> Anyone with link can view):',
      filter: input => input.trim().replace(/^['"]|['"]$/g, ''),
      validate: input => {
        if (input.startsWith('http://') || input.startsWith('https://')) return true;
        return fs.existsSync(input) ? true : 'File does not exist or URL is invalid!';
      }
    }
  ]);

  const source = fileSource.trim();
  const results = [];
  console.log(`\nReading from ${source}...\n`);

  let stream;
  if (source.startsWith('http://') || source.startsWith('https://')) {
    let finalUrl = source;
    // Auto convert Google Sheets sharing link to CSV export link
    if (source.includes('docs.google.com/spreadsheets') && source.includes('/edit')) {
      finalUrl = source.replace(/\/edit.*$/, '/export?format=csv');
      console.log(`Auto-converted to CSV URL: ${finalUrl}\n`);
    }

    try {
      const response = await axios({
        method: 'get',
        url: finalUrl,
        responseType: 'stream'
      });
      stream = response.data;
    } catch (e) {
      console.error(`\n❌ Failed to fetch CSV from URL: ${e.message}`);
      process.exit(1);
    }
  } else {
    stream = fs.createReadStream(source);
  }

  stream
    .pipe(csv())
    .on('data', (data) => {
      // Skip empty rows - check if at least IssueType and Summary exist
      const hasData = data.IssueType && data.IssueType.trim() !== '' && data.Summary && data.Summary.trim() !== '';
      if (hasData) results.push(data);
    })
    .on('end', async () => {
      if (results.length === 0) {
        console.log('⚠️  Không tìm thấy dòng nào hợp lệ (cần có IssueType và Summary).');
        return;
      }
      console.log(`Found ${results.length} valid rows. Starting import...\n`);
      
      let successCount = 0;
      let failCount = 0;
      let lastParentKey = null; // Track the most recently created non-subtask
      const createdTasks = []; // Collect created tasks for summary

      for (let i = 0; i < results.length; i++) {
        const row = results[i];
        
        if (!row.IssueType || !row.Summary) {
          console.error(`Row ${i+1}: ❌ Failed - Missing Required 'IssueType' or 'Summary'`);
          failCount++;
          continue;
        }

        const isSubtask = row.IssueType.trim().toLowerCase().replace('-', '') === 'subtask';

        const explicitParentKey = row.ParentKey && row.ParentKey.trim() !== '' ? row.ParentKey.trim() : null;

        if (isSubtask && !explicitParentKey && !lastParentKey) {
          console.error(`Row ${i+1}: ❌ Failed - Phát hiện Sub-task nhưng không có cột ParentKey và cũng không có Task cha nào tạo trước đó.`);
          failCount++;
          continue;
        }

        const data = {
          issueType: isSubtask ? 'Sub-task' : row.IssueType.trim(),
          summary: row.Summary.trim(),
          description: row.Description ? row.Description.trim() : undefined,
          dueDate: row.DueDate ? row.DueDate.trim() : undefined,
          priority: row.Priority ? row.Priority.trim() : undefined,
          assignee: row.Assignee ? row.Assignee.trim() : undefined,
          labels: row.Labels ? row.Labels.trim() : undefined,
          environment: row.Environment ? row.Environment.trim() : undefined,
        };

        if (isSubtask) {
          data.parentKey = explicitParentKey || lastParentKey;
        }

        const payload = buildPayload(data);
        const res = await createJiraIssue(payload, token);
        
        if (res.success) {
          if (isSubtask) {
            console.log(`Row ${i+1}: ✅ Created Sub-task ${res.key} (Child of ${data.parentKey})`);
          } else {
            console.log(`Row ${i+1}: ✅ Created ${data.issueType} ${res.key}`);
            lastParentKey = res.key;
          }
          createdTasks.push({
            stt: createdTasks.length + 1,
            key: res.key,
            type: isSubtask ? 'Sub-task' : data.issueType,
            summary: data.summary,
            url: res.url,
            parent: isSubtask ? data.parentKey : '-'
          });
          successCount++;
        } else {
          console.error(`Row ${i+1}: ❌ Failed`);
          console.error(`   Details: ${res.error}`);
          failCount++;
        }
      }

      console.log(`\n${'='.repeat(80)}`);
      console.log(`📋 KẾT QUẢ IMPORT`);
      console.log(`${'='.repeat(80)}`);
      console.log(`✅ Success: ${successCount} | ❌ Failed: ${failCount}\n`);

      if (createdTasks.length > 0) {
        console.log(`STT | Key        | Type      | Summary                                    | Link`);
        console.log(`${'─'.repeat(120)}`);
        for (const t of createdTasks) {
          const stt = String(t.stt).padEnd(3);
          const key = t.key.padEnd(10);
          const type = t.type.padEnd(9);
          const summary = t.summary.length > 40 ? t.summary.substring(0, 37) + '...' : t.summary.padEnd(40);
          console.log(`${stt} | ${key} | ${type} | ${summary} | ${t.url}`);
        }
        console.log(`${'─'.repeat(120)}\n`);

        // Ask to export Excel
        const { wantExport } = await inquirer.prompt([
          {
            type: 'confirm',
            name: 'wantExport',
            message: 'Bạn có muốn xuất kết quả ra file Excel không?',
            default: true
          }
        ]);

        if (wantExport) {
          await exportToExcel(createdTasks);
        }
      }
    });
}

async function exportToExcel(tasks) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Jira Import Results');

  // Define columns
  sheet.columns = [
    { header: 'STT', key: 'stt', width: 6 },
    { header: 'Key', key: 'key', width: 14 },
    { header: 'Type', key: 'type', width: 12 },
    { header: 'Summary', key: 'summary', width: 50 },
    { header: 'Parent', key: 'parent', width: 14 },
    { header: 'Link', key: 'url', width: 50 },
  ];

  // Style header row
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E86AB' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

  // Add data rows
  for (const t of tasks) {
    const row = sheet.addRow(t);
    // Make link clickable
    const linkCell = row.getCell('url');
    linkCell.value = { text: t.url, hyperlink: t.url };
    linkCell.font = { color: { argb: 'FF0563C1' }, underline: true };
  }

  // Auto-filter
  sheet.autoFilter = { from: 'A1', to: 'F1' };

  // Generate filename with timestamp
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `jira-import-${timestamp}.xlsx`;
  const filePath = path.resolve(process.cwd(), fileName);

  await workbook.xlsx.writeFile(filePath);
  console.log(`\n📁 Đã xuất file Excel: ${filePath}\n`);
}

async function main() {
  const token = process.env.JIRA_PAT;

  if (!token || !BASE_URL || !PROJECT_KEY) {
    console.error('❌ Error: Missing required environment variables. Check .env file (JIRA_PAT, JIRA_BASE_URL, JIRA_PROJECT_KEY).');
    process.exit(1);
  }

  const { flow } = await inquirer.prompt([
    {
      type: 'list',
      name: 'flow',
      message: 'Choose Input Method (Chọn cách nhập liệu):',
      choices: [
        { name: '1. Khởi tạo Thủ công (Manual Input)', value: 'manual' },
        { name: '2. Nhập hàng loạt từ file CSV/Google Sheet (Bulk Import)', value: 'csv' }
      ]
    }
  ]);

  if (flow === 'manual') {
    await manualFlow(token);
  } else {
    await csvFlow(token);
  }
}

main();
