{{- define "pitwall.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "pitwall.fullname" -}}
{{- if contains .Chart.Name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}

{{- define "pitwall.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{ include "pitwall.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "pitwall.selectorLabels" -}}
app.kubernetes.io/name: {{ include "pitwall.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "pitwall.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "pitwall.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/* The Secret holding the GitHub token, if there is one. */}}
{{- define "pitwall.tokenSecret" -}}
{{- if .Values.github.existingSecret }}
{{- .Values.github.existingSecret }}
{{- else if .Values.github.token }}
{{- include "pitwall.fullname" . }}
{{- end }}
{{- end }}

{{/* Host names the API answers besides localhost: extraHosts and the ingress hosts. */}}
{{- define "pitwall.hosts" -}}
{{- $hosts := list }}
{{- range .Values.extraHosts }}{{ $hosts = append $hosts . }}{{ end }}
{{- if .Values.ingress.enabled }}
{{- range .Values.ingress.hosts }}{{ $hosts = append $hosts .host }}{{ end }}
{{- end }}
{{- join "," $hosts }}
{{- end }}
