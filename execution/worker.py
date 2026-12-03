import ast
import base64
import contextlib
import json
import os
import stat
import sys
import tempfile
import traceback
from pathlib import Path


WORK = Path('/work')
LIMIT = 9_000_000
OUTPUT_LIMIT = 12_000
CHANNEL = sys.stdout
NAMESPACE = {'__name__': '__main__', 'inputs': Path('/work/inputs'), 'outputs': Path('/work/outputs')}


def send(packet):
    print(json.dumps(packet, ensure_ascii=True), file=CHANNEL, flush=True)


def basename(value):
    if not isinstance(value, str) or not value or len(value) > 160 or value in {'.', '..'}:
        raise ValueError('Invalid file name')
    if any(ord(char) < 32 or char in '/\\:' for char in value):
        raise ValueError('Invalid file name')
    return value


def literal_file(directory, name, flags):
    root = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        return os.open(basename(name), flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=root)
    finally:
        os.close(root)


def files():
    with os.scandir('outputs') as entries:
        return [{'name': item.name, 'bytes': item.stat(follow_symlinks=False).st_size}
                for item in entries if item.is_file(follow_symlinks=False)][:40]


class Output:
    encoding = 'utf-8'

    def __init__(self, request_id, stream):
        self.request_id = request_id
        self.stream = stream
        self.text = ''
        self.truncated = False

    def flush(self):
        pass

    def write(self, text):
        remaining = OUTPUT_LIMIT - len(self.text)
        chunk = text[:remaining]
        self.truncated |= len(text) > len(chunk)
        if chunk:
            self.text += chunk
            send({'id': self.request_id, 'stream': self.stream, 'text': chunk})
        return len(text)


def run(request):
    output = Output(request['id'], 'stdout')
    errors = Output(request['id'], 'stderr')
    exit_code = 0
    # Native libraries and inherited child descriptors may write independently of sys.stdout.
    with tempfile.TemporaryFile(dir='/tmp') as native_out, tempfile.TemporaryFile(dir='/tmp') as native_err:
        original_out, original_err = os.dup(1), os.dup(2)
        try:
            os.dup2(native_out.fileno(), 1)
            os.dup2(native_err.fileno(), 2)
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
                code = ast.parse(request['code'], filename='<DD Python>', mode='exec')
                expression = code.body.pop().value if code.body and isinstance(code.body[-1], ast.Expr) else None
                exec(compile(code, '<DD Python>', 'exec'), NAMESPACE)
                if expression is not None:
                    result = eval(compile(ast.Expression(expression), '<DD Python>', 'eval'), NAMESPACE)
                    if result is not None:
                        from reprlib import repr as short_repr
                        print(short_repr(result))
        except BaseException:
            exit_code = 1
            errors.write(traceback.format_exc(limit=10))
        finally:
            os.dup2(original_out, 1)
            os.dup2(original_err, 2)
            os.close(original_out)
            os.close(original_err)
        for handle, stream in [(native_out, output), (native_err, errors)]:
            handle.seek(0)
            stream.write(handle.read(OUTPUT_LIMIT * 4 + 1).decode('utf-8', 'replace'))
    os.chdir(WORK)
    return {'exitCode': exit_code, 'stdout': output.text, 'stderr': errors.text,
            'truncated': output.truncated or errors.truncated, 'files': files()}


def perform(request):
    action = request['action']
    if action == 'run':
        return run(request)
    if action == 'files':
        return {'files': files()}
    if action == 'input':
        data = base64.b64decode(request['data'], validate=True)
        if len(data) > LIMIT:
            raise ValueError('File exceeds the transfer limit')
        with os.fdopen(literal_file('inputs', request['name'], os.O_WRONLY | os.O_CREAT | os.O_EXCL), 'wb') as handle:
            handle.write(data)
        return {}
    if action == 'export':
        with os.fdopen(literal_file('outputs', request['name'], os.O_RDONLY), 'rb') as handle:
            metadata = os.fstat(handle.fileno())
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_size > LIMIT:
                raise ValueError('Output is not a regular file within the transfer limit')
            data = handle.read(LIMIT + 1)
            if len(data) > LIMIT:
                raise ValueError('Output exceeds the transfer limit')
            return {'data': base64.b64encode(data).decode('ascii')}
    raise ValueError('Unknown action')


if __name__ == '__main__':
    CHANNEL = os.fdopen(os.dup(1), 'w', encoding='utf-8', buffering=1)
    os.chdir(WORK)
    for folder in ('inputs', 'outputs'):
        Path(folder).mkdir(mode=0o700)
    send({'ready': True})
    for line in sys.stdin:
        request = json.loads(line)
        try:
            response = {'result': perform(request)}
        except Exception as error:
            response = {'error': str(error)[:400]}
        send({'id': request['id'], **response})
