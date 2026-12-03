import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {cleanExecutionRuns,executionSandbox} from '../src/execution-sandbox.mjs';

test('execution history accepts only bounded outputs and files from the same chat',()=>{
  const file={name:'тест.pdf',size:200,href:'/api/execution/files/chat/12345678-1234-1234-1234-123456789abc'};
  const [run]=cleanExecutionRuns([{id:'run',tool:'python_execute',state:'completed',stdout:'x'.repeat(15000),
    files:[file,{...file,href:file.href.replace('/chat/','/other/')}]}],'chat');
  assert.equal(run.stdout.length,12000);
  assert.deepEqual(run.files,[file]);
});

test('real local Docker executes Python with session state, files, no host network and cancellation',{
  skip:process.env.DD_TEST_EXECUTION!=='1'&&'Build the local execution image and set DD_TEST_EXECUTION=1.',timeout:30000
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'dd-execution-test-'));
  const sandbox=executionSandbox(root,{enabled:()=>true});
  t.after(async()=>{
    await sandbox.close();
    await rm(root,{recursive:true,force:true});
  });
  const signal=AbortSignal.timeout(25000);
  assert.equal((await sandbox.status()).python,'ready');
  const attachments=['фиолетовый\n','фиолетовый цвет\n'].map((text,index)=>({name:`пример${index}.txt`,
    data:'data:text/plain;base64,'+Buffer.from(text).toString('base64')}));
  assert.equal((await sandbox.inputs('alpha',attachments,signal)).length,2);
  const {stdout,exitCode}=await sandbox.run('alpha',`import os, socket
import numpy, scipy, sympy, pandas, matplotlib, cv2, PIL
left, right = (file.read_text().strip() for file in sorted(inputs.glob('*.txt')))
print(sorted([left, right]))
print(socket.if_nameindex())
print('DD_HOST_CANARY' in os.environ)
print(os.path.exists('/var/run/docker.sock'))`,[],signal);
  assert.equal(exitCode,0,stdout);
  assert.match(stdout,/фиолетовый цвет/);
  assert.match(stdout,/\[\(1, 'lo'\)\]\nFalse\nFalse/);
  assert.equal((await sandbox.run('alpha','assert left == right',[],signal)).exitCode,1);
  const created=await sandbox.run('alpha',`from docx import Document
from pptx import Presentation
from openpyxl import Workbook, load_workbook
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from pypdf import PdfReader
import matplotlib.pyplot as plt
doc = Document()
doc.add_paragraph('Привет')
doc.save(outputs/'Тест.docx')
book = Workbook()
book.active['A1'] = len(left)
book.save(outputs/'Тест.xlsx')
assert isinstance(load_workbook(outputs/'Тест.xlsx').active['A1'].value, int)
ppt = Presentation()
ppt.slides.add_slide(ppt.slide_layouts[0]).shapes.title.text = 'Привет'
ppt.save(outputs/'Тест.pptx')
pdfmetrics.registerFont(TTFont('DejaVu', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
page = canvas.Canvas(str(outputs/'Тест.pdf'))
page.setFont('DejaVu', 12)
page.drawString(40, 750, 'Привет')
page.save()
assert 'Привет' in PdfReader(outputs/'Тест.pdf').pages[0].extract_text()
plt.plot([len(left),len(right)])
plt.savefig(outputs/'Тест.png')
print('files ready')`,[],signal);
  assert.equal(created.exitCode,0,created.stderr);
  assert.equal(created.files.length,5);
  assert.equal((await sandbox.run('beta','assert not list(inputs.iterdir())\nassert "left" not in globals()',[],signal)).exitCode,0);
  const artifact=await sandbox.export('alpha','Тест.pdf',signal);
  await assert.rejects(sandbox.export('alpha','../inputs/secret',signal),error=>error.toolProblem?.code==='EXECUTION_FILE');
  assert.ok((await sandbox.file(artifact.href)).bytes.subarray(0,5).equals(Buffer.from('%PDF-')));
  const cancellation=new AbortController();
  const running=sandbox.run('alpha',`import subprocess, time
subprocess.Popen(['sleep', '120'])
print('started')
time.sleep(120)`,[],cancellation.signal,(_stream,text)=>{
    if(text.includes('started'))cancellation.abort();
  });
  await assert.rejects(running,{name:'AbortError'});
  assert.equal((await sandbox.status()).sessions,1);
  assert.equal((await sandbox.file(artifact.href)).size,artifact.size);
});
