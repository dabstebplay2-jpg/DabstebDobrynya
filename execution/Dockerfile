FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64

RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /opt/dd/requirements.txt
RUN pip install --no-cache-dir -r /opt/dd/requirements.txt && pip check

COPY worker.py /opt/dd/worker.py
LABEL org.dabstebdobrynya.execution="1"
ENTRYPOINT ["/usr/bin/timeout", "--signal=KILL", "1800s", "/usr/local/bin/python", "-u", "/opt/dd/worker.py"]
