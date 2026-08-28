# ============================================================
# Repasse para a aplicação
#
# O Host original é preservado: o servidor usa esse valor para
# decidir se a requisição é do site ou do painel. Sobrescrevê-lo
# (com $proxy_host, por exemplo) faria o painel responder no
# domínio público — exatamente o que não se quer.
# ============================================================
proxy_pass http://aplicacao;
proxy_http_version 1.1;

proxy_set_header Host              $host;
proxy_set_header X-Real-IP         $remote_addr;
proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header Connection        "";

proxy_connect_timeout 5s;
proxy_send_timeout    30s;
proxy_read_timeout    30s;

# Se a aplicação cair, o Nginx falha rápido em vez de segurar a
# conexão do visitante esperando.
proxy_next_upstream error timeout http_502 http_503;
proxy_buffering on;
proxy_buffer_size 8k;
proxy_buffers 16 8k;
